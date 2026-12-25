import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Request, Response } from 'express';
import { Auth } from '../../../common/decorators/auth.decorator';
import { RequestUser } from '../../auth/jwt-payload.type';
import {
  BatchProductionPlansDto,
  CreateProductionPlanDto,
  ExportProductionPlansDto,
  ForecastPlanDto,
  ImportProductionPlansDto,
  QueryEligiblePoProductsDto,
  QueryProductionPlansDto,
  QueryScopedWorkshopsDto,
  QueryWorkshopAssignmentsDto,
  RecalculatePlanDto,
  RedistributePlanDto,
  ToggleActualUnlockDto,
  TransferWorkshopDto,
  UpdatePlanActualsDto,
  UpdatePlanDaysDto,
  UpdateProductionPlanDto,
  UpdateWorkshopAssignmentsDto,
} from './dto';
import { DynamicTargetEngineService } from './dynamic-target-engine.service';
import { ProductionPlanAssignmentsService } from './production-plan-assignments.service';
import { ProductionPlanExcelService } from './production-plan-excel.service';
import { PRODUCTION_PLAN_PERMISSIONS } from './production-plans.policy';
import { ProductionPlansService } from './production-plans.service';
import { ProductionPlansSseService } from './production-plans-sse.service';
import { ProductionPlanTransferService } from './production-plan-transfer.service';

type AuthenticatedRequest = Request & { user: RequestUser };

@ApiTags('Production Plans')
@ApiBearerAuth()
@Controller('production-plans')
export class ProductionPlansController {
  constructor(
    private readonly plansService: ProductionPlansService,
    private readonly assignmentsService: ProductionPlanAssignmentsService,
    private readonly engineService: DynamicTargetEngineService,
    private readonly transferService: ProductionPlanTransferService,
    private readonly excelService: ProductionPlanExcelService,
    private readonly sseService: ProductionPlansSseService,
  ) {}

  // =========================================================================
  // 1. STATIC ROUTES (Bắt buộc khai báo trước /:id)
  // =========================================================================

  @Get('my-scope')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.VIEW)
  @ApiOkResponse({
    description: 'Phạm vi xưởng và quyền thao tác của user hiện tại',
  })
  getMyScope(@Req() req: AuthenticatedRequest) {
    return this.plansService.getMyScope(req.user);
  }

  @Get('workshops')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.VIEW)
  @ApiOkResponse({
    description: 'Danh sách xưởng trong phạm vi truy cập kèm thống kê kỳ',
  })
  listWorkshops(
    @Query() query: QueryScopedWorkshopsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.plansService.listScopedWorkshops(req.user, query);
  }

  @Get('po-products')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.MANAGE)
  @ApiOkResponse({
    description: 'Danh sách sản phẩm PO hợp lệ để lên kế hoạch sản xuất',
  })
  listEligiblePoProducts(@Query() query: QueryEligiblePoProductsDto) {
    return this.plansService.searchEligiblePoProducts(query);
  }

  @Get('workshop-assignments')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.ASSIGNMENTS_MANAGE)
  @ApiOkResponse({
    description: 'Danh sách NVKH và các xưởng đang được phân công phụ trách',
  })
  listWorkshopAssignments(@Query() query: QueryWorkshopAssignmentsDto) {
    return this.assignmentsService.listAssignments(query);
  }

  @Put('workshop-assignments/:userId')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.ASSIGNMENTS_MANAGE)
  @ApiOkResponse({
    description: 'Cập nhật danh sách xưởng phụ trách cho 1 NVKH',
  })
  updateWorkshopAssignments(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdateWorkshopAssignmentsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.assignmentsService.replaceUserWorkshops(userId, dto, req.user);
  }

  @Post('batch')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.MANAGE)
  @ApiOkResponse({
    description: 'Tạo/cập nhật nhiều tháng liên tiếp cho 1 mã sản phẩm & xưởng',
  })
  batchUpsert(
    @Body() dto: BatchProductionPlansDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.plansService.batchUpsert(dto, req.user);
  }

  @Get('events')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.VIEW)
  streamEvents(@Req() req: AuthenticatedRequest, @Res() res: Response): void {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const subscription = this.sseService
      .subscribe(req.user.id, req.user.roleCode)
      .subscribe({
        next: (frame) => {
          if (res.writableEnded || res.destroyed) return;
          if (frame.comment) {
            res.write(`: ${frame.comment}\n\n`);
            return;
          }
          if (frame.id) res.write(`id: ${frame.id}\n`);
          if (frame.event) res.write(`event: ${frame.event}\n`);
          if (frame.data) res.write(`data: ${frame.data}\n`);
          res.write('\n');
        },
        complete: () => {
          if (!res.writableEnded) res.end();
        },
      });

    req.on('close', () => {
      subscription.unsubscribe();
      if (!res.writableEnded) res.end();
    });
  }

  @Get('export')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.EXPORT)
  async exportExcel(
    @Query() query: ExportProductionPlansDto,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ): Promise<void> {
    const { buffer, fileName } = await this.excelService.exportWorkbook(
      req.user,
      query,
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(fileName)}"`,
    );
    res.send(buffer);
  }

  @Get('import/template')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.MANAGE)
  async downloadImportTemplate(@Res() res: Response): Promise<void> {
    const { buffer, fileName } =
      await this.excelService.generateImportTemplate();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(fileName)}"`,
    );
    res.send(buffer);
  }

  @Post('import')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.MANAGE)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }),
  )
  importExcel(
    @UploadedFile()
    file: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
    @Body() dto: ImportProductionPlansDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.excelService.importWorkbook(file, dto, req.user);
  }

  // =========================================================================
  // 2. COLLECTION & RESOURCE ROUTES (/:id)
  // =========================================================================

  @Get()
  @Auth(PRODUCTION_PLAN_PERMISSIONS.VIEW)
  @ApiOkResponse({
    description: 'Lấy lưới Kế hoạch Sản xuất, KPI và tiến độ 4 cấp',
  })
  findAll(
    @Query() query: QueryProductionPlansDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.plansService.findAll(req.user, query);
  }

  @Post()
  @Auth(PRODUCTION_PLAN_PERMISSIONS.MANAGE)
  @ApiOkResponse({ description: 'Tạo mới 1 dòng kế hoạch sản xuất' })
  create(
    @Body() dto: CreateProductionPlanDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.plansService.create(dto, req.user);
  }

  @Get(':id')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.VIEW)
  @ApiOkResponse({ description: 'Chi tiết 1 dòng kế hoạch sản xuất' })
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.plansService.findOne(req.user, id);
  }

  @Patch(':id')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.MANAGE)
  @ApiOkResponse({
    description: 'Cập nhật dòng kế hoạch sản xuất (header và/hoặc ngày)',
  })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductionPlanDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.plansService.update(id, dto, req.user);
  }

  @Patch(':id/days')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.MANAGE)
  @ApiOkResponse({ description: 'Cập nhật kế hoạch ngày / mở khóa ô khóa tay' })
  updateDays(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePlanDaysDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.plansService.updateDays(id, dto, req.user);
  }

  @Patch(':id/actuals')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.ACTUALS_UPDATE)
  @ApiOkResponse({
    description: 'Nhập/cập nhật sản lượng thực tế xưởng theo ngày',
  })
  updateActuals(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePlanActualsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.plansService.updateActuals(id, dto, req.user);
  }

  @Patch(':id/actual-unlock')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.MANAGE)
  @ApiOkResponse({
    description:
      'TPKH/SA mở khóa hoặc khóa lại quyền chấm bù sản lượng quá khứ của NVKH',
  })
  toggleActualUnlock(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ToggleActualUnlockDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.plansService.toggleActualUnlock(id, dto, req.user);
  }

  @Delete(':id')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.MANAGE)
  @ApiOkResponse({
    description:
      'Xóa kế hoạch (yêu cầu ?force=true nếu đã có sản lượng thực tế)',
  })
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('force') force: string | undefined,
    @Req() req: AuthenticatedRequest,
  ) {
    const forceDelete = force === 'true' || force === '1';
    return this.plansService.remove(id, forceDelete, req.user);
  }

  @Post(':id/recalculate')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.MANAGE)
  @ApiOkResponse({
    description: 'Tái cân đối phần thiếu/dư sang các ngày tương lai chưa khóa',
  })
  recalculate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RecalculatePlanDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.engineService.recalculate(id, dto, req.user);
  }

  @Post(':id/forecast')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.VIEW)
  @ApiOkResponse({
    description: 'Máy tính dự báo chỉ đọc (4 chế độ, so sánh A/B)',
  })
  forecast(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ForecastPlanDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.engineService.forecast(id, dto, req.user);
  }

  @Post(':id/redistribute')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.MANAGE)
  @ApiOkResponse({ description: 'Tái phân bổ mạnh & tràn tháng (Spillover)' })
  redistribute(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RedistributePlanDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.engineService.redistribute(id, dto, req.user);
  }

  @Post(':id/transfer-workshop')
  @Auth(PRODUCTION_PLAN_PERMISSIONS.MANAGE)
  @ApiOkResponse({
    description: 'Chuyển toàn phần hoặc chia tải sang xưởng đích',
  })
  transferWorkshop(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TransferWorkshopDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.transferService.transferWorkshop(id, dto, req.user);
  }
}
