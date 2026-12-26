import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as ExcelJS from 'exceljs';
import { DataSource, In, Repository } from 'typeorm';
import {
  AuditEventType,
  PoStatus,
  ProductStatus,
  RecordStatus,
} from '../../../common/enums/database.enums';
import { ErrorCode } from '../../../common/enums/error-code.enum';
import { validateFileMagicBytes } from '../../../common/utils/file-magic-bytes.util';
import { assertAllowedFile } from '../../../common/utils/file-validation';
import { AuditService } from '../../audit/audit.service';
import { EntityFieldChange } from '../../audit/entity-diff.util';
import { RequestUser } from '../../auth/jwt-payload.type';
import { Workshop } from '../../master-data/entities/Workshop.entity';
import { PurchaseOrder } from '../../purchase-orders/entities/PurchaseOrder.entity';
import { PurchaseOrderProduct } from '../../purchase-orders/entities/PurchaseOrderProduct.entity';
import { ProductionPlan } from '../entities/ProductionPlan.entity';
import { ProductionPlanDay } from '../entities/ProductionPlanDay.entity';
import { ExportProductionPlansDto, ImportProductionPlansDto } from './dto';
import {
  formatIsoDate,
  getDaysInMonth,
  getMonthEndDate,
  getTodayVN,
  isDateInYearMonth,
  isSunday,
  isValidIsoDate,
  toIsoDateString,
} from './production-plan-date.util';
import { ProductionPlansService } from './production-plans.service';
import { ProductionPlansSseService } from './production-plans-sse.service';
import type {
  FeasibilityStatus,
  HealthStatus,
  PlanPeriodDescriptor,
  ProductionPlanView,
} from './production-plan.types';

const MAX_IMPORT_EXCEL_BYTES = 10 * 1024 * 1024;
const XLSX_ALLOWLIST: Record<string, string[]> = {
  '.xlsx': [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/zip',
    'application/octet-stream',
    'application/x-zip-compressed',
  ],
};

const FEASIBILITY_LABELS: Record<FeasibilityStatus, string> = {
  completed: 'Đã hoàn thành',
  on_track: 'Kịp / Vượt mục tiêu',
  at_risk: 'Sấp xỉ (Cần tăng tốc)',
  off_track: 'Không kịp mục tiêu',
  not_started: 'Chưa bắt đầu',
};

const HEALTH_FILL_COLORS: Record<HealthStatus, string | null> = {
  green: 'FFD1FAE5',
  yellow: 'FFFEF3C7',
  red: 'FFFEE2E2',
  in_progress: 'FFE0E7FF',
  neutral: null,
};

export type ImportRowError = {
  rowNumber: number;
  column: string;
  code: string;
  message: string;
};

export type ImportPreviewItem = {
  rowNumber: number;
  poCode: string;
  productCode: string;
  workshopCode: string;
  planYear: number;
  planMonth: number;
  plannedQuantity: number;
  scheduledQuantity: number;
  action: 'create' | 'update';
  skippedLockedDates?: string[];
};

export type ImportPlansResponse = {
  dryRun: boolean;
  summary: {
    totalRows: number;
    validRows: number;
    toCreate: number;
    toUpdate: number;
    errorRows: number;
  };
  errors: ImportRowError[];
  previewItems: ImportPreviewItem[];
};

type ParsedImportRow = {
  rowNumber: number;
  poCode: string;
  productCode: string;
  productId: string;
  workshopCode: string;
  workshopId: string;
  planYear: number;
  planMonth: number;
  plannedQuantity: number;
  startDate: string | null;
  endDate: string | null;
  note: string | null;
  days: Array<{ planDate: string; plannedQuantity: number }>;
  existingPlan: ProductionPlan | null;
  existingActualTotal: number;
};

function cellToString(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) {
    return toIsoDateString(val) ?? '';
  }
  if (typeof val === 'object') {
    if ('result' in val && val.result !== undefined) {
      return cellToString(val.result as ExcelJS.CellValue);
    }
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText
        .map((part) => part.text)
        .join('')
        .trim();
    }
    if ('text' in val && typeof val.text === 'string') {
      return val.text.trim();
    }
    return '';
  }
  return String(val).trim();
}

export function cellToOptionalInt(val: ExcelJS.CellValue): number | null {
  const raw =
    val !== null && typeof val === 'object' && 'result' in val
      ? (val.result as ExcelJS.CellValue)
      : val;
  if (typeof raw === 'number') {
    return Number.isInteger(raw) ? raw : Number.NaN;
  }

  const str = cellToString(raw);
  if (!str) return null;
  if (/^\d+$/.test(str)) return Number(str);
  // 1.000 | 1,000 | 1.234.567: cùng một dấu, mỗi nhóm đủ 3 chữ số
  if (/^\d{1,3}([.,])\d{3}(?:\1\d{3})*$/.test(str)) {
    return Number(str.replace(/[.,]/g, ''));
  }
  return Number.NaN;
}

@Injectable()
export class ProductionPlanExcelService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(ProductionPlan)
    private readonly plansRepo: Repository<ProductionPlan>,
    @InjectRepository(ProductionPlanDay)
    private readonly daysRepo: Repository<ProductionPlanDay>,
    @InjectRepository(PurchaseOrder)
    private readonly poRepo: Repository<PurchaseOrder>,
    @InjectRepository(PurchaseOrderProduct)
    private readonly poProductsRepo: Repository<PurchaseOrderProduct>,
    @InjectRepository(Workshop)
    private readonly workshopsRepo: Repository<Workshop>,
    private readonly plansService: ProductionPlansService,
    private readonly auditService: AuditService,
    private readonly sseService: ProductionPlansSseService,
  ) {}

  async exportWorkbook(
    user: RequestUser,
    query: ExportProductionPlansDto,
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const format = query.format ?? 'single_month';
    const data = await this.plansService.findAll(user, query);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'TAMI ERP';
    workbook.created = new Date();

    if (format === 'multi_sheets') {
      for (const period of data.meta.periods) {
        const sheetName = `T${String(period.month).padStart(2, '0')}_${period.year}`;
        const periodItems = data.items.filter(
          (i) => i.planYear === period.year && i.planMonth === period.month,
        );
        this.buildPlanSheet(workbook, sheetName, [period], periodItems);
      }
    } else if (format === 'merged_timeline') {
      this.buildPlanSheet(
        workbook,
        'Ke_Hoach_Gop',
        data.meta.periods,
        data.items,
      );
    } else {
      const first =
        data.meta.periods.find(
          (p) => p.year === query.year && p.month === query.month,
        ) ?? data.meta.periods[0];
      const sheetName = first
        ? `KHSX_T${String(first.month).padStart(2, '0')}_${first.year}`
        : 'KHSX';
      const periodItems = first
        ? data.items.filter(
            (i) => i.planYear === first.year && i.planMonth === first.month,
          )
        : data.items;
      this.buildPlanSheet(
        workbook,
        sheetName,
        first ? [first] : [],
        periodItems,
      );
    }

    this.buildSummaryKpiSheet(workbook, data.summary, data.items);

    const arrayBuffer = await workbook.xlsx.writeBuffer();
    const firstPeriod =
      format === 'single_month'
        ? (data.meta.periods.find(
            (p) => p.year === query.year && p.month === query.month,
          ) ?? data.meta.periods[0])
        : data.meta.periods[0];
    const suffix = firstPeriod
      ? `${firstPeriod.year}-${String(firstPeriod.month).padStart(2, '0')}`
      : 'export';
    return {
      buffer: Buffer.from(arrayBuffer),
      fileName: `ke-hoach-san-xuat-${suffix}.xlsx`,
    };
  }

  private buildPlanSheet(
    workbook: ExcelJS.Workbook,
    sheetName: string,
    periods: PlanPeriodDescriptor[],
    items: ProductionPlanView[],
  ): void {
    const sheet = workbook.addWorksheet(sheetName.slice(0, 31));
    const dateColumns: Array<{ iso: string; label: string; isSun: boolean }> =
      [];
    for (const p of periods) {
      for (let d = 1; d <= p.daysInMonth; d++) {
        const iso = formatIsoDate(p.year, p.month, d);
        dateColumns.push({
          iso,
          label:
            periods.length > 1
              ? `${String(d).padStart(2, '0')}/${String(p.month).padStart(2, '0')}`
              : String(d).padStart(2, '0'),
          isSun: isSunday(iso),
        });
      }
    }

    const baseHeaders = [
      'STT',
      'Xưởng',
      'Mã PO',
      'Khách hàng',
      'Mã SP',
      'Tên SP',
      'Tổng đơn PO',
      'KH ban đầu',
      'Đã rải ngày',
      'Thực tế',
      '% Hoàn thành KH',
      '% Tiến độ đến nay',
      'Khả năng hoàn thành',
      'Hạn giao SP',
      'Ghi chú',
      'Dòng',
    ];

    const headerRow = sheet.addRow([
      ...baseHeaders,
      ...dateColumns.map((c) => (c.isSun ? `${c.label} (CN)` : c.label)),
    ]);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1E3A8A' },
    };
    headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
    headerRow.height = 24;

    items.forEach((item, idx) => {
      const dayMap = new Map(item.days.map((d) => [d.planDate, d]));

      const plannedRow = sheet.addRow([
        idx + 1,
        this.sanitizeExcelText(`${item.workshopCode} - ${item.workshopName}`),
        this.sanitizeExcelText(item.poCode),
        this.sanitizeExcelText(item.customerName),
        this.sanitizeExcelText(item.productCode),
        this.sanitizeExcelText(item.productName),
        item.orderQuantity,
        item.plannedQuantity,
        item.scheduledQuantity,
        item.totalActualQuantity,
        item.metrics.completionRateVsInitialPlan !== null
          ? `${item.metrics.completionRateVsInitialPlan}%`
          : '—',
        item.metrics.paceRateToDate !== null
          ? `${item.metrics.paceRateToDate}%`
          : '—',
        FEASIBILITY_LABELS[item.metrics.feasibility.status],
        item.productDeadline ?? item.poDeadline ?? '',
        this.sanitizeExcelText(item.note ?? ''),
        'KH',
        ...dateColumns.map((c) => dayMap.get(c.iso)?.plannedQuantity || ''),
      ]);

      const actualRow = sheet.addRow([
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        item.metrics.feasibility.projectedFinishDate
          ? `Dự kiến xong: ${item.metrics.feasibility.projectedFinishDate}`
          : '',
        '',
        '',
        'TT',
        ...dateColumns.map((c) => {
          const d = dayMap.get(c.iso);
          return d && d.actualQuantity > 0 ? d.actualQuantity : '';
        }),
      ]);

      // Tô màu trạng thái Xanh / Vàng / Đỏ cho cột Tiến độ & Khả năng hoàn thành
      const paceColor = HEALTH_FILL_COLORS[item.metrics.paceHealth];
      if (paceColor) {
        plannedRow.getCell(12).fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: paceColor },
        };
      }
      const feasColor =
        item.metrics.feasibility.status === 'completed' ||
        item.metrics.feasibility.status === 'on_track'
          ? 'FFD1FAE5'
          : item.metrics.feasibility.status === 'at_risk'
            ? 'FFFEF3C7'
            : item.metrics.feasibility.status === 'off_track'
              ? 'FFFEE2E2'
              : null;
      if (feasColor) {
        plannedRow.getCell(13).fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: feasColor },
        };
      }

      // Tô màu từng ô ngày thực tế & Chủ nhật
      dateColumns.forEach((col, cIdx) => {
        const colNum = baseHeaders.length + 1 + cIdx;
        if (col.isSun) {
          plannedRow.getCell(colNum).fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFF3F4F6' },
          };
          actualRow.getCell(colNum).fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFF3F4F6' },
          };
          return;
        }
        const day = dayMap.get(col.iso);
        if (day) {
          const fill = HEALTH_FILL_COLORS[day.health];
          if (fill) {
            actualRow.getCell(colNum).fill = {
              type: 'pattern',
              pattern: 'solid',
              fgColor: { argb: fill },
            };
          }
        }
      });

      actualRow.font = { bold: true };
    });

    sheet.columns.forEach((col, i) => {
      col.width = i < 6 ? 18 : i < baseHeaders.length ? 14 : 7;
    });
    sheet.views = [{ state: 'frozen', xSplit: 6, ySplit: 1 }];
  }

  private sanitizeExcelText(value: string | null | undefined): string {
    if (!value) return '';
    return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  }

  private buildSummaryKpiSheet(
    workbook: ExcelJS.Workbook,
    summary: Awaited<ReturnType<ProductionPlansService['findAll']>>['summary'],
    items: ProductionPlanView[],
  ): void {
    const sheet = workbook.addWorksheet('Tong_Hop_KPI');
    sheet.addRow(['CHỈ SỐ TỔNG HỢP KẾ HOẠCH SẢN XUẤT']).font = {
      bold: true,
      size: 13,
    };
    sheet.addRow(['Số dòng kế hoạch', summary.planCount]);
    sheet.addRow([
      'Tổng SL đơn hàng PO (không cộng trùng SP)',
      summary.totalUniqueOrderQuantity,
    ]);
    sheet.addRow(['Tổng SL Kế hoạch ban đầu', summary.totalPlannedQuantity]);
    sheet.addRow(['Tổng SL Đã rải ngày', summary.totalScheduledQuantity]);
    sheet.addRow(['Tổng SL Thực tế', summary.totalActualQuantity]);
    sheet.addRow([
      'Tỷ lệ tiến độ lũy kế đến hiện tại (%)',
      summary.overallPaceRate ?? 0,
    ]);
    sheet.addRow([
      'Phân bổ trạng thái dòng (Xanh / Vàng / Đỏ / Chưa chạy)',
      `${summary.healthCounts.green} / ${summary.healthCounts.yellow} / ${summary.healthCounts.red} / ${summary.healthCounts.neutral}`,
    ]);
    sheet.addRow([]);

    const riskHeader = sheet.addRow([
      'DANH SÁCH DÒNG CẢNH BÁO KHẢ NĂNG HOÀN THÀNH',
    ]);
    riskHeader.font = { bold: true };
    const tableHeader = sheet.addRow([
      'Xưởng',
      'Mã PO',
      'Mã SP',
      'Tháng/Năm',
      'KH ban đầu',
      'Thực tế',
      'Trạng thái',
      'Dự kiến xong',
      'Chi tiết đánh giá',
    ]);
    tableHeader.font = { bold: true };

    for (const item of items) {
      if (
        item.metrics.feasibility.status !== 'off_track' &&
        item.metrics.feasibility.status !== 'at_risk'
      ) {
        continue;
      }
      sheet.addRow([
        `${item.workshopCode} - ${item.workshopName}`,
        item.poCode,
        item.productCode,
        `${String(item.planMonth).padStart(2, '0')}/${item.planYear}`,
        item.plannedQuantity,
        item.totalActualQuantity,
        FEASIBILITY_LABELS[item.metrics.feasibility.status],
        item.metrics.feasibility.projectedFinishDate ?? '—',
        item.metrics.feasibility.summaryText,
      ]);
    }

    sheet.columns.forEach((col, idx) => {
      col.width = idx === 8 ? 50 : 20;
    });
  }

  async generateImportTemplate(): Promise<{
    buffer: Buffer;
    fileName: string;
  }> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Nhap_Ke_Hoach');

    const headers = [
      'Mã PO',
      'Mã sản phẩm',
      'Mã xưởng',
      'Năm',
      'Tháng',
      'SL kế hoạch ban đầu',
      'Ngày bắt đầu',
      'Ngày kết thúc',
      'Ghi chú',
      ...Array.from({ length: 31 }, (_, i) => `Ngày ${i + 1}`),
    ];
    const headerRow = sheet.addRow(headers);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1E3A8A' },
    };

    sheet.addRow([
      'PO-2026-001',
      'A01-TSHIRT',
      'AS1',
      2026,
      4,
      400,
      '2026-04-06',
      '2026-04-20',
      'Ví dụ mẫu — xóa dòng này trước khi nhập thật',
      '',
      '',
      '',
      '',
      '',
      35,
      35,
      35,
    ]);

    const guide = workbook.addWorksheet('Huong_Dan_Va_Xuong');
    guide.addRow(['HƯỚNG DẪN NHẬP KẾ HOẠCH SẢN XUẤT']).font = { bold: true };
    guide.addRow(['1. Mã PO không được ở trạng thái Nháp hoặc Đã hủy.']);
    guide.addRow([
      '2. Ngày bắt đầu / kết thúc định dạng YYYY-MM-DD và phải thuộc đúng Năm/Tháng.',
    ]);
    guide.addRow([
      '3. Các cột Ngày 1..31 nhập số nguyên >= 0 (chỉ nhập trong số ngày hợp lệ của tháng).',
    ]);
    guide.addRow([]);
    guide.addRow(['DANH SÁCH XƯỞNG ĐANG HOẠT ĐỘNG']).font = { bold: true };
    guide.addRow(['Mã xưởng', 'Tên xưởng', 'Công suất/ngày']);

    const workshops = await this.workshopsRepo.find({
      where: { status: RecordStatus.ACTIVE },
      order: { workshopCode: 'ASC' },
    });
    for (const ws of workshops) {
      guide.addRow([ws.workshopCode, ws.name, ws.dailyCapacity]);
    }

    sheet.columns.forEach((col, i) => {
      col.width = i < 9 ? 18 : 8;
    });
    guide.columns.forEach((col) => {
      col.width = 28;
    });

    const buf = await workbook.xlsx.writeBuffer();
    return {
      buffer: Buffer.from(buf),
      fileName: 'mau-nhap-ke-hoach-san-xuat.xlsx',
    };
  }

  async importWorkbook(
    file: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
    dto: ImportProductionPlansDto,
    actor: RequestUser,
  ): Promise<ImportPlansResponse> {
    if (!file || !file.buffer?.length) {
      throw new BadRequestException('Vui lòng chọn tệp Excel (.xlsx).');
    }

    assertAllowedFile(file.originalname, file.mimetype, file.size, {
      allowlist: XLSX_ALLOWLIST,
      maxSizeBytes: MAX_IMPORT_EXCEL_BYTES,
    });
    validateFileMagicBytes('.xlsx', file.buffer);

    const mode = dto.mode ?? 'PATCH';
    const dryRun = dto.dryRun ?? true;

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(file.buffer as unknown as ArrayBuffer);
    const sheet = workbook.worksheets[0];
    if (!sheet) {
      throw new BadRequestException('Tệp Excel không có sheet dữ liệu nào.');
    }

    const [allPos, allProducts, allWorkshops, existingPlans] =
      await Promise.all([
        this.poRepo.find(),
        this.poProductsRepo.find(),
        this.workshopsRepo.find(),
        this.plansRepo.find(),
      ]);

    const poByCode = new Map(
      allPos.map((p) => [p.poCode.trim().toUpperCase(), p]),
    );
    const productsByPoAndCode = new Map<string, PurchaseOrderProduct>();
    for (const prod of allProducts) {
      productsByPoAndCode.set(
        `${prod.purchaseOrderId}::${prod.productCode.trim().toUpperCase()}`,
        prod,
      );
    }
    const wsByCode = new Map(
      allWorkshops.map((w) => [w.workshopCode.trim().toUpperCase(), w]),
    );
    const existingPlanByKey = new Map(
      existingPlans.map((p) => [
        `${p.productId}::${p.workshopId}::${p.planYear}::${p.planMonth}`,
        p,
      ]),
    );

    const existingPlanIds = existingPlans.map((p) => p.id);
    const existingDays =
      existingPlanIds.length === 0
        ? []
        : await this.daysRepo.find({
            where: { productionPlanId: In(existingPlanIds) },
            select: [
              'productionPlanId',
              'planDate',
              'actualQuantity',
              'isManualOverride',
            ],
          });
    const actualByPlanId = new Map<string, number>();
    const lockedDatesByPlanId = new Map<string, Set<string>>();
    const todayVN = getTodayVN();
    for (const d of existingDays) {
      actualByPlanId.set(
        d.productionPlanId,
        (actualByPlanId.get(d.productionPlanId) ?? 0) + d.actualQuantity,
      );
      if (d.isManualOverride) {
        const dStr = toIsoDateString(d.planDate);
        if (dStr) {
          const set = lockedDatesByPlanId.get(d.productionPlanId) ?? new Set();
          set.add(dStr);
          lockedDatesByPlanId.set(d.productionPlanId, set);
        }
      }
    }

    const errors: ImportRowError[] = [];
    const parsedRows: ParsedImportRow[] = [];
    const seenKeys = new Set<string>();
    let totalRows = 0;

    for (let rowNum = 2; rowNum <= sheet.rowCount; rowNum++) {
      const row = sheet.getRow(rowNum);
      const poCode = cellToString(row.getCell(1).value);
      const productCode = cellToString(row.getCell(2).value);
      const workshopCode = cellToString(row.getCell(3).value);
      const yearVal = cellToOptionalInt(row.getCell(4).value);
      const monthVal = cellToOptionalInt(row.getCell(5).value);
      const plannedQtyVal = cellToOptionalInt(row.getCell(6).value);
      const startDate = cellToString(row.getCell(7).value) || null;
      const endDate = cellToString(row.getCell(8).value) || null;
      const note = cellToString(row.getCell(9).value) || null;

      if (!poCode && !productCode && !workshopCode) continue;
      totalRows += 1;

      const rowErrorsBefore = errors.length;
      const po = poByCode.get(poCode.toUpperCase());
      if (!po) {
        errors.push({
          rowNumber: rowNum,
          column: 'Mã PO',
          code: ErrorCode.RESOURCE_NOT_FOUND,
          message: `Không tìm thấy đơn hàng "${poCode}".`,
        });
      } else if (po.archivedAt) {
        errors.push({
          rowNumber: rowNum,
          column: 'Mã PO',
          code: ErrorCode.PO_ARCHIVED,
          message: `${poCode} đã lưu trữ.`,
        });
      } else if (po.status === PoStatus.DRAFT) {
        errors.push({
          rowNumber: rowNum,
          column: 'Mã PO',
          code: ErrorCode.PO_DRAFT_NOT_ELIGIBLE,
          message: `${poCode} đang ở trạng thái Nháp, chưa được phép lên kế hoạch.`,
        });
      } else if (po.status === PoStatus.CANCELLED) {
        errors.push({
          rowNumber: rowNum,
          column: 'Mã PO',
          code: ErrorCode.PO_CANCELLED,
          message: `${poCode} đã bị hủy.`,
        });
      }

      const product = po
        ? productsByPoAndCode.get(`${po.id}::${productCode.toUpperCase()}`)
        : undefined;
      if (po && !product) {
        errors.push({
          rowNumber: rowNum,
          column: 'Mã sản phẩm',
          code: ErrorCode.RESOURCE_NOT_FOUND,
          message: `Không tìm thấy mã sản phẩm "${productCode}" trong ${poCode}.`,
        });
      } else if (product?.status === ProductStatus.CANCELLED) {
        errors.push({
          rowNumber: rowNum,
          column: 'Mã sản phẩm',
          code: ErrorCode.PRODUCT_CANCELLED,
          message: `Sản phẩm "${productCode}" đã bị hủy.`,
        });
      }

      const ws = wsByCode.get(workshopCode.toUpperCase());
      if (!ws) {
        errors.push({
          rowNumber: rowNum,
          column: 'Mã xưởng',
          code: ErrorCode.RESOURCE_NOT_FOUND,
          message: `Không tìm thấy mã xưởng "${workshopCode}".`,
        });
      } else if (ws.status !== RecordStatus.ACTIVE) {
        errors.push({
          rowNumber: rowNum,
          column: 'Mã xưởng',
          code: ErrorCode.WORKSHOP_INACTIVE,
          message: `Xưởng "${workshopCode}" đang ngừng hoạt động.`,
        });
      }

      if (
        yearVal === null ||
        Number.isNaN(yearVal) ||
        yearVal < 2000 ||
        yearVal > 2200
      ) {
        errors.push({
          rowNumber: rowNum,
          column: 'Năm',
          code: ErrorCode.VALIDATION_ERROR,
          message: 'Năm phải là số nguyên từ 2000 đến 2200.',
        });
      }

      if (
        monthVal === null ||
        Number.isNaN(monthVal) ||
        monthVal < 1 ||
        monthVal > 12
      ) {
        errors.push({
          rowNumber: rowNum,
          column: 'Tháng',
          code: ErrorCode.VALIDATION_ERROR,
          message: 'Tháng phải là số nguyên từ 1 đến 12.',
        });
      }

      if (
        plannedQtyVal === null ||
        Number.isNaN(plannedQtyVal) ||
        plannedQtyVal < 0
      ) {
        errors.push({
          rowNumber: rowNum,
          column: 'SL kế hoạch ban đầu',
          code: ErrorCode.VALIDATION_ERROR,
          message: 'SL kế hoạch ban đầu phải là số nguyên >= 0.',
        });
      }

      const validPeriod =
        yearVal !== null &&
        monthVal !== null &&
        !Number.isNaN(yearVal) &&
        !Number.isNaN(monthVal) &&
        yearVal >= 2000 &&
        yearVal <= 2200 &&
        monthVal >= 1 &&
        monthVal <= 12;

      if (startDate) {
        if (!isValidIsoDate(startDate)) {
          errors.push({
            rowNumber: rowNum,
            column: 'Ngày bắt đầu',
            code: ErrorCode.INVALID_DATE_RANGE,
            message: `Ngày bắt đầu "${startDate}" không đúng định dạng YYYY-MM-DD.`,
          });
        } else if (
          validPeriod &&
          !isDateInYearMonth(startDate, yearVal, monthVal)
        ) {
          errors.push({
            rowNumber: rowNum,
            column: 'Ngày bắt đầu',
            code: ErrorCode.INVALID_DATE_RANGE,
            message: `Ngày bắt đầu "${startDate}" không thuộc tháng ${monthVal}/${yearVal}.`,
          });
        }
      }

      if (endDate) {
        if (!isValidIsoDate(endDate)) {
          errors.push({
            rowNumber: rowNum,
            column: 'Ngày kết thúc',
            code: ErrorCode.INVALID_DATE_RANGE,
            message: `Ngày kết thúc "${endDate}" không đúng định dạng YYYY-MM-DD.`,
          });
        } else if (
          validPeriod &&
          !isDateInYearMonth(endDate, yearVal, monthVal)
        ) {
          errors.push({
            rowNumber: rowNum,
            column: 'Ngày kết thúc',
            code: ErrorCode.INVALID_DATE_RANGE,
            message: `Ngày kết thúc "${endDate}" không thuộc tháng ${monthVal}/${yearVal}.`,
          });
        } else if (
          startDate &&
          isValidIsoDate(startDate) &&
          endDate < startDate
        ) {
          errors.push({
            rowNumber: rowNum,
            column: 'Ngày kết thúc',
            code: ErrorCode.INVALID_DATE_RANGE,
            message: 'Ngày kết thúc không được nhỏ hơn ngày bắt đầu.',
          });
        }
      }

      const days: Array<{ planDate: string; plannedQuantity: number }> = [];
      if (validPeriod) {
        const maxDay = getDaysInMonth(yearVal, monthVal);
        for (let d = 1; d <= 31; d++) {
          const val = cellToOptionalInt(row.getCell(9 + d).value);
          if (val === null) continue;
          if (d > maxDay) {
            errors.push({
              rowNumber: rowNum,
              column: `Ngày ${d}`,
              code: ErrorCode.INVALID_DATE_RANGE,
              message: `Tháng ${String(monthVal).padStart(2, '0')}/${yearVal} chỉ có ${maxDay} ngày.`,
            });
            continue;
          }
          if (Number.isNaN(val) || val < 0) {
            errors.push({
              rowNumber: rowNum,
              column: `Ngày ${d}`,
              code: ErrorCode.VALIDATION_ERROR,
              message: `Giá trị Ngày ${d} phải là số nguyên >= 0.`,
            });
            continue;
          }
          // Giữ cả số 0 điền rõ ràng để phân biệt với ô trống (null)
          days.push({
            planDate: formatIsoDate(yearVal, monthVal, d),
            plannedQuantity: val,
          });
        }
      }

      if (product && ws && validPeriod) {
        const key = `${product.id}::${ws.id}::${yearVal}::${monthVal}`;
        if (seenKeys.has(key)) {
          errors.push({
            rowNumber: rowNum,
            column: 'Mã sản phẩm',
            code: ErrorCode.DUPLICATE_PRODUCTION_PLAN,
            message: `Bị trùng cặp (${poCode}, ${productCode}, ${workshopCode}, ${monthVal}/${yearVal}) ngay trong tệp Excel.`,
          });
        } else {
          seenKeys.add(key);
        }

        const existingPlan = existingPlanByKey.get(key) ?? null;
        const existingActualTotal = existingPlan
          ? (actualByPlanId.get(existingPlan.id) ?? 0)
          : 0;

        if (!existingPlan) {
          const pastMonth = getMonthEndDate(yearVal, monthVal) < todayVN;
          const pastDay = days.find(
            (d) => d.plannedQuantity > 0 && d.planDate < todayVN,
          );
          if (pastMonth || pastDay) {
            errors.push({
              rowNumber: rowNum,
              column: pastMonth
                ? 'Tháng'
                : `Ngày ${Number(pastDay!.planDate.slice(-2))}`,
              code: ErrorCode.PAST_PLAN_PERIOD_NOT_ALLOWED,
              message: pastMonth
                ? `Không được lập kế hoạch mới cho tháng quá khứ (${String(monthVal).padStart(2, '0')}/${yearVal}).`
                : `Không được lập kế hoạch mới cho ngày quá khứ (${pastDay!.planDate}).`,
            });
          }
        } else if (mode === 'PATCH') {
          const mergedStart =
            startDate ?? toIsoDateString(existingPlan.startDate);
          const mergedEnd = endDate ?? toIsoDateString(existingPlan.endDate);
          if (mergedStart && mergedEnd && mergedStart > mergedEnd) {
            errors.push({
              rowNumber: rowNum,
              column: 'Ngày bắt đầu',
              code: ErrorCode.INVALID_DATE_RANGE,
              message: `Sau khi gộp với kế hoạch hiện có, ngày bắt đầu (${mergedStart}) lớn hơn ngày kết thúc (${mergedEnd}).`,
            });
          }
        }

        if (
          mode === 'REPLACE_MONTH' &&
          existingActualTotal > 0 &&
          !dto.confirmOverwriteActuals
        ) {
          errors.push({
            rowNumber: rowNum,
            column: 'Mã sản phẩm',
            code: ErrorCode.PLAN_HAS_ACTUAL_PRODUCTION,
            message: `Dòng này đã có ${existingActualTotal} sp thực tế. Chế độ REPLACE_MONTH cần xác nhận hoặc dùng chế độ PATCH để giữ nguyên sản lượng thực tế.`,
          });
        }

        if (errors.length === rowErrorsBefore && plannedQtyVal !== null) {
          parsedRows.push({
            rowNumber: rowNum,
            poCode: po!.poCode,
            productCode: product.productCode,
            productId: product.id,
            workshopCode: ws.workshopCode,
            workshopId: ws.id,
            planYear: yearVal,
            planMonth: monthVal,
            plannedQuantity: plannedQtyVal,
            startDate,
            endDate,
            note,
            days,
            existingPlan,
            existingActualTotal,
          });
        }
      }
    }

    const errorRowSet = new Set(errors.map((e) => e.rowNumber));
    const previewItems: ImportPreviewItem[] = parsedRows.map((r) => {
      const lockedSet =
        r.existingPlan && mode === 'PATCH'
          ? lockedDatesByPlanId.get(r.existingPlan.id)
          : undefined;
      const skippedLockedDates = lockedSet
        ? r.days.map((d) => d.planDate).filter((dStr) => lockedSet.has(dStr))
        : [];
      return {
        rowNumber: r.rowNumber,
        poCode: r.poCode,
        productCode: r.productCode,
        workshopCode: r.workshopCode,
        planYear: r.planYear,
        planMonth: r.planMonth,
        plannedQuantity: r.plannedQuantity,
        scheduledQuantity: r.days.reduce(
          (sum, d) => sum + d.plannedQuantity,
          0,
        ),
        action: r.existingPlan ? 'update' : 'create',
        ...(skippedLockedDates.length > 0 ? { skippedLockedDates } : {}),
      };
    });

    const summary = {
      totalRows,
      validRows: parsedRows.length,
      toCreate: previewItems.filter((p) => p.action === 'create').length,
      toUpdate: previewItems.filter((p) => p.action === 'update').length,
      errorRows: errorRowSet.size,
    };

    if (dryRun) {
      return { dryRun: true, summary, errors, previewItems };
    }

    if (errors.length > 0) {
      throw new BadRequestException({
        code: ErrorCode.IMPORT_VALIDATION_FAILED,
        message: `Tệp Excel có ${errorRowSet.size} dòng lỗi. Vui lòng sửa toàn bộ lỗi trước khi nhập.`,
        details: { summary, errors },
      });
    }

    const touchedWorkshopIds = new Set<string>();
    const touchedPeriods: Array<{ year: number; month: number }> = [];
    const touchedPlanIds: string[] = [];

    await this.dataSource.transaction(async (manager) => {
      const planRepo = manager.getRepository(ProductionPlan);
      const dayRepo = manager.getRepository(ProductionPlanDay);
      const now = new Date();
      const replaceMonth = mode === 'REPLACE_MONTH';

      for (const item of parsedRows) {
        touchedWorkshopIds.add(item.workshopId);
        touchedPeriods.push({ year: item.planYear, month: item.planMonth });

        let targetPlan = await planRepo.findOne({
          where: {
            productId: item.productId,
            workshopId: item.workshopId,
            planYear: item.planYear,
            planMonth: item.planMonth,
          },
          lock: { mode: 'pessimistic_write' },
        });

        if (!targetPlan) {
          try {
            targetPlan = await planRepo.save(
              planRepo.create({
                productId: item.productId,
                workshopId: item.workshopId,
                planYear: item.planYear,
                planMonth: item.planMonth,
                plannedQuantity: item.plannedQuantity,
                startDate: item.startDate,
                endDate: item.endDate,
                note: item.note,
                rowVersion: 1,
                createdBy: actor.id,
                updatedBy: actor.id,
                createdAt: now,
                updatedAt: now,
              }),
            );
          } catch (err: unknown) {
            const pgErr = err as {
              code?: string;
              driverError?: { code?: string };
            };
            if (
              pgErr?.code === '23505' ||
              pgErr?.driverError?.code === '23505'
            ) {
              throw new ConflictException({
                code: ErrorCode.DUPLICATE_PRODUCTION_PLAN,
                message: `Sản phẩm ${item.productCode} tại xưởng ${item.workshopCode} tháng ${String(item.planMonth).padStart(2, '0')}/${item.planYear} vừa được người khác tạo. Vui lòng thử lại.`,
              });
            }
            throw err;
          }
          const initialDays = item.days.filter((d) => d.plannedQuantity > 0);
          if (initialDays.length > 0) {
            await dayRepo.save(
              initialDays.map((d) =>
                dayRepo.create({
                  productionPlanId: targetPlan!.id,
                  planDate: d.planDate,
                  plannedQuantity: d.plannedQuantity,
                  actualQuantity: 0,
                  isManualOverride: false,
                }),
              ),
            );
          }
          await this.auditService.recordEntityChange(manager, {
            aggregateType: 'ProductionPlan',
            aggregateId: targetPlan.id,
            actorId: actor.id,
            actorRole: actor.roleCode,
            targetLabel: `${item.poCode} / ${item.productCode} — ${item.workshopCode} (${String(item.planMonth).padStart(2, '0')}/${item.planYear})`,
            eventType: AuditEventType.CREATED,
            reason: `Nhập từ tệp Excel (${file.originalname})`,
            changes: [
              {
                fieldName: 'plannedQuantity',
                oldValue: null,
                newValue: item.plannedQuantity,
              },
              ...initialDays.map((d) => ({
                fieldName: `${d.planDate}::plannedQuantityDay`,
                oldValue: 0,
                newValue: d.plannedQuantity,
              })),
            ],
          });
        } else {
          const oldPlanned = targetPlan.plannedQuantity;
          targetPlan.plannedQuantity = item.plannedQuantity;
          if (replaceMonth || item.startDate !== null) {
            targetPlan.startDate = item.startDate;
          }
          if (replaceMonth || item.endDate !== null) {
            targetPlan.endDate = item.endDate;
          }
          if (replaceMonth || item.note !== null) {
            targetPlan.note = item.note;
          }

          const finalStart = toIsoDateString(targetPlan.startDate);
          const finalEnd = toIsoDateString(targetPlan.endDate);
          if (finalStart && finalEnd && finalStart > finalEnd) {
            throw new BadRequestException({
              code: ErrorCode.INVALID_DATE_RANGE,
              message: `Dòng ${item.rowNumber}: Ngày bắt đầu (${finalStart}) không được lớn hơn ngày kết thúc (${finalEnd}).`,
            });
          }

          targetPlan.rowVersion = Number(targetPlan.rowVersion) + 1;
          targetPlan.updatedBy = actor.id;
          targetPlan.updatedAt = now;
          await planRepo.save(targetPlan);

          const existingDaysList = await dayRepo.find({
            where: { productionPlanId: targetPlan.id },
          });
          const byDate = new Map(
            existingDaysList.map((d) => [toIsoDateString(d.planDate) ?? '', d]),
          );
          const incomingByDate = new Map(
            item.days.map((d) => [d.planDate, d.plannedQuantity]),
          );

          const toSave: ProductionPlanDay[] = [];
          const dayChanges: EntityFieldChange[] = [];

          for (const [dStr, qty] of incomingByDate.entries()) {
            const existing = byDate.get(dStr);
            if (existing) {
              if (!replaceMonth && existing.isManualOverride) continue;
              if (existing.plannedQuantity !== qty) {
                dayChanges.push({
                  fieldName: `${dStr}::plannedQuantityDay`,
                  oldValue: existing.plannedQuantity,
                  newValue: qty,
                });
                existing.plannedQuantity = qty;
                if (replaceMonth) existing.isManualOverride = false;
                toSave.push(existing);
              }
            } else if (qty > 0) {
              dayChanges.push({
                fieldName: `${dStr}::plannedQuantityDay`,
                oldValue: 0,
                newValue: qty,
              });
              toSave.push(
                dayRepo.create({
                  productionPlanId: targetPlan.id,
                  planDate: dStr,
                  plannedQuantity: qty,
                  actualQuantity: 0,
                  isManualOverride: false,
                }),
              );
            }
          }

          if (replaceMonth) {
            for (const [dStr, existing] of byDate.entries()) {
              if (!incomingByDate.has(dStr) && existing.plannedQuantity !== 0) {
                dayChanges.push({
                  fieldName: `${dStr}::plannedQuantityDay`,
                  oldValue: existing.plannedQuantity,
                  newValue: 0,
                });
                existing.plannedQuantity = 0;
                existing.isManualOverride = false;
                toSave.push(existing);
              }
            }
          }
          if (toSave.length > 0) await dayRepo.save(toSave);

          await this.auditService.recordEntityChange(manager, {
            aggregateType: 'ProductionPlan',
            aggregateId: targetPlan.id,
            actorId: actor.id,
            actorRole: actor.roleCode,
            targetLabel: `${item.poCode} / ${item.productCode} — ${item.workshopCode} (${String(item.planMonth).padStart(2, '0')}/${item.planYear})`,
            eventType: AuditEventType.UPDATED,
            reason: `Cập nhật từ tệp Excel (${file.originalname}, chế độ ${mode})`,
            changes: [
              {
                fieldName: 'plannedQuantity',
                oldValue: oldPlanned,
                newValue: item.plannedQuantity,
              },
              ...dayChanges,
            ],
          });
        }

        touchedPlanIds.push(targetPlan.id);
      }
    });

    await this.sseService.emitPlanEvent({
      event: 'plans:imported',
      workshopIds: [...touchedWorkshopIds],
      periods: touchedPeriods,
      planIds: touchedPlanIds,
      actorId: actor.id,
      timestamp: new Date().toISOString(),
    });

    return { dryRun: false, summary, errors: [], previewItems };
  }
}
