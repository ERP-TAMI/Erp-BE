import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import {
  ConflictException,
  BadRequestException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { PurchaseOrdersService } from './purchase-orders.service';
import {
  ConfirmPoDocumentVersionDto,
  SaveProductOperationStepsDto,
} from './dto';
import { CreatePoProductDto } from './dto/po-product.dto';
import { PurchaseOrder } from './entities/PurchaseOrder.entity';
import { PurchaseOrderDocument } from './entities/PurchaseOrderDocument.entity';
import { PurchaseOrderProduct } from './entities/PurchaseOrderProduct.entity';
import { PurchaseOrderProductOperationStep } from './entities/PurchaseOrderProductOperationStep.entity';
import { PurchaseOrderProductSampleRound } from './entities/PurchaseOrderProductSampleRound.entity';
import { PurchaseOrderProductSampleImage } from './entities/PurchaseOrderProductSampleImage.entity';
import { PurchaseOrderProductDocument } from './entities/PurchaseOrderProductDocument.entity';
import { PurchaseOrderProductColor } from './entities/PurchaseOrderProductColor.entity';
import { PurchaseOrderProductColorSize } from './entities/PurchaseOrderProductColorSize.entity';
import { Style } from '../styles/entities/Style.entity';
import { StyleOperationStep } from '../styles/entities/StyleOperationStep.entity';
import { StyleSampleRound } from '../styles/entities/StyleSampleRound.entity';
import { StyleSampleImage } from '../styles/entities/StyleSampleImage.entity';
import { StyleDocument } from '../styles/entities/StyleDocument.entity';
import { ProductionDocument } from '../production/entities/ProductionDocument.entity';
import { ProductionDocumentSizeRow } from '../production/entities/ProductionDocumentSizeRow.entity';
import { ProductionDocumentSection } from '../production/entities/ProductionDocumentSection.entity';
import { ProductionDocumentImage } from '../production/entities/ProductionDocumentImage.entity';
import { Document } from '../documents/entities/Document.entity';
import { DocumentVersion } from '../documents/entities/DocumentVersion.entity';
import { Customer } from '../master-data/entities/Customer.entity';
import {
  PoStatus,
  ProductStatus,
  DocumentPurpose,
} from '../../common/enums/database.enums';
import { STORAGE_SERVICE, StorageService } from '../storage/storage.interface';
import { Bom } from '../boms/entities/Bom.entity';
import { AuditService } from '../audit/audit.service';

describe('PurchaseOrdersService', () => {
  let service: PurchaseOrdersService;

  const mockPoRepo = {
    findOne: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
    createQueryBuilder: jest.fn(),
    remove: jest.fn(),
  };

  const mockAuditService = {
    recordEntityChange: jest.fn().mockResolvedValue(undefined),
  };
  const ACTOR = { id: 'user-1', roleCode: 'SA' };
  const auditCalls = () =>
    mockAuditService.recordEntityChange.mock.calls.map((call) => call[1]);

  const mockPoDocRepo = {
    find: jest.fn(),
    findAndCount: jest.fn(),
    findOne: jest.fn(),
    count: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
    remove: jest.fn(),
  };

  const mockProductRepo = {
    find: jest.fn(),
    findOne: jest.fn(),
    count: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
    remove: jest.fn(),
    createQueryBuilder: jest.fn(),
  };

  const mockDocRepo = {
    find: jest.fn(),
    findOne: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
  };

  const mockDocVersionRepo = {
    find: jest.fn(),
    findOne: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
  };

  const mockCustomerRepo = {
    findOne: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
  };

  const mockStyleRepo = {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockImplementation((opts: any) => {
      const id = opts?.where?.id || 'd9b2d63d-a233-4f9e-a89e-2938804918e7';
      return Promise.resolve({
        id,
        styleCode: 'STYLE-002',
        styleName: 'Áo T-Shirt',
      });
    }),
    create: jest.fn().mockImplementation((dto: any) => dto),
    save: jest
      .fn()
      .mockImplementation((entity: any) => Promise.resolve(entity)),
  };

  const mockGenericRepo = {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn().mockImplementation((dto: any) => dto),
    save: jest
      .fn()
      .mockImplementation((entity: any) =>
        Promise.resolve({ id: 'mock-id', ...entity }),
      ),
    remove: jest.fn().mockResolvedValue(undefined),
    delete: jest.fn().mockResolvedValue({ affected: 1 }),
    createQueryBuilder: jest.fn(),
  };

  // Fixtures cho nhánh clone "Tài liệu đính kèm" khi addProduct import từ Style.
  // Rỗng theo mặc định (test hiện có không set) nên các test khác không bị ảnh hưởng.
  let mockStyleDocuments: Array<{ documentId: string; purpose: string }> = [];
  let mockSourceDocumentsById: Record<
    string,
    {
      id: string;
      documentCode: string;
      title: string;
      currentVersionId: string;
    }
  > = {};
  let mockSourceVersionsById: Record<
    string,
    {
      id: string;
      originalFileName: string;
      storageKey: string;
      mimeType: string;
      byteSize: number;
      sha256: string | null;
      status: string;
    }
  > = {};

  // Fixtures cho nhánh upsert-theo-id khi sửa màu.
  let mockExistingColors: Array<{
    id: string;
    productId: string;
    colorName: string;
    ratio?: string | null;
    orderIndex: number;
  }> = [];
  let mockExistingColorSizes: Array<{
    productColorId: string;
    sizeLabel: string;
    quantity: number;
  }> = [];
  let mockExistingSteps: Array<Record<string, unknown>> = [];

  let storageMock: jest.Mocked<StorageService>;
  let txColorRepoMock: { find: jest.Mock; save: jest.Mock; delete: jest.Mock };
  let txColorSizeRepoMock: { save: jest.Mock; delete: jest.Mock };
  let txDocRepoMock: { create: jest.Mock; save: jest.Mock };
  let txVersionRepoMock: { create: jest.Mock; save: jest.Mock };
  let txPoDocRepoMock: { create: jest.Mock; save: jest.Mock };
  let txProductDocRepoMock: { create: jest.Mock; save: jest.Mock };
  let txSampleRoundRepoMock: {
    count: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
  };
  let txSampleImageRepoMock: { create: jest.Mock; save: jest.Mock };

  const mockDataSource = {
    transaction: jest.fn().mockImplementation((cb: any) => {
      const manager = {
        findOne: jest.fn().mockImplementation((entity: any, options: any) => {
          if (entity === Style) {
            return Promise.resolve({
              id: options?.where?.id || 'd9b2d63d-a233-4f9e-a89e-2938804918e7',
              styleCode: 'STYLE-002',
              styleName: 'Áo T-Shirt',
            });
          }
          if (entity === Document) {
            return Promise.resolve(
              mockSourceDocumentsById[options?.where?.id] || null,
            );
          }
          if (entity === DocumentVersion) {
            return Promise.resolve(
              mockSourceVersionsById[options?.where?.id] || null,
            );
          }
          return Promise.resolve(null);
        }),
        find: jest.fn().mockImplementation((entity: any) => {
          if (entity === DocumentVersion) {
            return mockDocVersionRepo.find();
          }
          if (entity === StyleDocument) {
            return Promise.resolve(mockStyleDocuments);
          }
          if (entity === PurchaseOrderProductColor) {
            return Promise.resolve(mockExistingColors);
          }
          if (entity === PurchaseOrderProductColorSize) {
            return Promise.resolve(mockExistingColorSizes);
          }
          if (entity === PurchaseOrderProductOperationStep) {
            return Promise.resolve(mockExistingSteps);
          }
          return Promise.resolve([]);
        }),
        create: jest.fn().mockImplementation((entity: any, dto: any) => {
          if (entity === PurchaseOrderProduct) {
            return mockProductRepo.create(dto);
          }
          if (entity === Document) return txDocRepoMock.create(dto);
          if (entity === DocumentVersion) return txVersionRepoMock.create(dto);
          if (entity === PurchaseOrderProductDocument)
            return txProductDocRepoMock.create(dto);
          return dto;
        }),
        save: jest
          .fn()
          .mockImplementation((entityOrTarget: any, maybeEntity: any) => {
            const target = maybeEntity || entityOrTarget;
            if (entityOrTarget === PurchaseOrder)
              return mockPoRepo.save(target);
            if (entityOrTarget === PurchaseOrderDocument)
              return mockPoDocRepo.save(target);
            if (entityOrTarget === PurchaseOrderProduct || !maybeEntity) {
              mockProductRepo.save(target);
              return Promise.resolve(target);
            }
            if (entityOrTarget === Document) return txDocRepoMock.save(target);
            if (entityOrTarget === DocumentVersion)
              return txVersionRepoMock.save(target);
            if (entityOrTarget === PurchaseOrderProductDocument)
              return txProductDocRepoMock.save(target);
            if (entityOrTarget === PurchaseOrderProductColor)
              return txColorRepoMock.save(target);
            if (entityOrTarget === PurchaseOrderProductColorSize)
              return txColorSizeRepoMock.save(target);
            return Promise.resolve(target);
          }),
        delete: jest.fn().mockImplementation((entity: any, criteria: any) => {
          if (entity === PurchaseOrderProductColor)
            return txColorRepoMock.delete(criteria);
          if (entity === PurchaseOrderProductColorSize)
            return txColorSizeRepoMock.delete(criteria);
          return Promise.resolve({ affected: 1 });
        }),
        remove: jest
          .fn()
          .mockImplementation((entity: any, target: any) =>
            entity === PurchaseOrderDocument
              ? mockPoDocRepo.remove(target)
              : Promise.resolve(undefined),
          ),
        getRepository: jest.fn().mockImplementation((entity: any) => {
          if (entity === Document) return txDocRepoMock;
          if (entity === DocumentVersion) return txVersionRepoMock;
          if (entity === PurchaseOrderDocument) return txPoDocRepoMock;
          if (entity === PurchaseOrderProductDocument)
            return txProductDocRepoMock;
          if (entity === PurchaseOrderProductSampleRound)
            return txSampleRoundRepoMock;
          if (entity === PurchaseOrderProductSampleImage)
            return txSampleImageRepoMock;
          return mockGenericRepo;
        }),
      };
      return cb(manager);
    }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    // Mọi thao tác ghi cấp sản phẩm giờ tra PO để chặn khi PO đã khóa/hủy.
    mockPoRepo.findOne.mockReset();
    mockPoRepo.findOne.mockResolvedValue({
      id: 'po-1',
      status: PoStatus.IN_PROGRESS,
    });

    mockStyleDocuments = [];
    mockSourceDocumentsById = {};
    mockSourceVersionsById = {};
    mockExistingColors = [];
    mockExistingColorSizes = [];
    mockExistingSteps = [];

    txColorRepoMock = {
      find: jest
        .fn()
        .mockImplementation(() => Promise.resolve(mockExistingColors)),
      save: jest
        .fn()
        .mockImplementation((v: any) =>
          Promise.resolve(v.id ? v : { id: 'new-color-id', ...v }),
        ),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    txColorSizeRepoMock = {
      save: jest
        .fn()
        .mockImplementation((v: any) =>
          Promise.resolve(
            Array.isArray(v)
              ? v.map((item, idx) => ({ id: `size-${idx}`, ...item }))
              : { id: 'size-0', ...v },
          ),
        ),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    // findOne chỉ trả thông tin chung kèm hai số đếm, nên mọi test đi qua nó
    // đều cần count có giá trị mặc định.
    mockProductRepo.count.mockResolvedValue(0);
    mockPoDocRepo.count.mockResolvedValue(0);
    mockPoDocRepo.findAndCount.mockResolvedValue([[], 0]);

    storageMock = {
      getPresignedPutUrl: jest.fn().mockResolvedValue('https://s3.example/put'),
      getPresignedGetUrl: jest.fn().mockResolvedValue('https://s3.example/get'),
      deleteObject: jest.fn(),
      putObject: jest.fn(),
      copyObject: jest.fn().mockResolvedValue(undefined),
      headObject: jest.fn().mockResolvedValue({ exists: true }),
      getObjectBuffer: jest
        .fn()
        .mockResolvedValue(Buffer.from('%PDF-1.5 test')),
      getObjectHead: jest.fn().mockResolvedValue(Buffer.from('%PDF-1.5 test')),
      isTrustedObjectHost: jest.fn().mockReturnValue(true),
    };

    txDocRepoMock = {
      create: jest.fn().mockImplementation((v) => v),
      save: jest.fn().mockImplementation((v) => ({ id: 'doc-1', ...v })),
    };
    txVersionRepoMock = {
      create: jest.fn().mockImplementation((v) => v),
      save: jest.fn().mockImplementation((v) => ({ id: 'version-1', ...v })),
    };
    txPoDocRepoMock = {
      create: jest.fn().mockImplementation((v) => v),
      save: jest.fn().mockResolvedValue(undefined),
    };
    txProductDocRepoMock = {
      create: jest.fn().mockImplementation((v) => v),
      save: jest.fn().mockResolvedValue(undefined),
    };
    txSampleRoundRepoMock = {
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockImplementation((v) => v),
      save: jest
        .fn()
        .mockImplementation((v) => Promise.resolve({ id: 'round-1', ...v })),
    };
    txSampleImageRepoMock = {
      create: jest.fn().mockImplementation((v) => v),
      save: jest
        .fn()
        .mockImplementation((v) =>
          Promise.resolve(
            Array.isArray(v)
              ? v.map((item, idx) => ({ id: `image-${idx}`, ...item }))
              : { id: 'image-0', ...v },
          ),
        ),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PurchaseOrdersService,
        {
          provide: DataSource,
          useValue: mockDataSource,
        },
        {
          provide: getRepositoryToken(PurchaseOrder),
          useValue: mockPoRepo,
        },
        {
          provide: getRepositoryToken(PurchaseOrderDocument),
          useValue: mockPoDocRepo,
        },
        {
          provide: getRepositoryToken(PurchaseOrderProduct),
          useValue: mockProductRepo,
        },
        {
          provide: getRepositoryToken(PurchaseOrderProductOperationStep),
          useValue: mockGenericRepo,
        },
        {
          provide: getRepositoryToken(PurchaseOrderProductSampleRound),
          useValue: mockGenericRepo,
        },
        {
          provide: getRepositoryToken(PurchaseOrderProductSampleImage),
          useValue: mockGenericRepo,
        },
        {
          provide: getRepositoryToken(PurchaseOrderProductDocument),
          useValue: mockGenericRepo,
        },
        {
          provide: getRepositoryToken(PurchaseOrderProductColor),
          useValue: mockGenericRepo,
        },
        {
          provide: getRepositoryToken(PurchaseOrderProductColorSize),
          useValue: mockGenericRepo,
        },
        {
          provide: getRepositoryToken(Style),
          useValue: mockStyleRepo,
        },
        {
          provide: getRepositoryToken(StyleOperationStep),
          useValue: mockGenericRepo,
        },
        {
          provide: getRepositoryToken(StyleSampleRound),
          useValue: mockGenericRepo,
        },
        {
          provide: getRepositoryToken(StyleSampleImage),
          useValue: mockGenericRepo,
        },
        {
          provide: getRepositoryToken(StyleDocument),
          useValue: mockGenericRepo,
        },
        {
          provide: getRepositoryToken(ProductionDocument),
          useValue: mockGenericRepo,
        },
        {
          provide: getRepositoryToken(ProductionDocumentSizeRow),
          useValue: mockGenericRepo,
        },
        {
          provide: getRepositoryToken(ProductionDocumentSection),
          useValue: mockGenericRepo,
        },
        {
          provide: getRepositoryToken(ProductionDocumentImage),
          useValue: mockGenericRepo,
        },
        {
          provide: getRepositoryToken(Document),
          useValue: mockDocRepo,
        },
        {
          provide: getRepositoryToken(DocumentVersion),
          useValue: mockDocVersionRepo,
        },
        {
          provide: getRepositoryToken(Customer),
          useValue: mockCustomerRepo,
        },
        { provide: STORAGE_SERVICE, useValue: storageMock },
        { provide: AuditService, useValue: mockAuditService },
      ],
    }).compile();

    service = module.get<PurchaseOrdersService>(PurchaseOrdersService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('previewDocument from S3', () => {
    beforeEach(() => {
      mockPoDocRepo.findOne.mockResolvedValue({
        purchaseOrderId: 'po-1',
        documentId: 'doc-1',
      });
      mockDocRepo.findOne.mockResolvedValue({
        id: 'doc-1',
        currentVersionId: 'version-1',
      });
      mockDocVersionRepo.findOne.mockResolvedValue({
        id: 'version-1',
        storageKey: 'purchase-orders/po-1/notes.txt',
        originalFileName: 'notes.txt',
      });
      storageMock.getPresignedGetUrl.mockResolvedValue(
        'https://storage.example/preview',
      );
      storageMock.headObject.mockResolvedValue({ exists: true, sizeBytes: 12 });
      storageMock.getObjectBuffer.mockResolvedValue(Buffer.from('S3 document'));
    });

    it('reads text from S3 and returns a signed URL', async () => {
      await expect(
        service.previewDocument('po-1', 'doc-1'),
      ).resolves.toMatchObject({
        type: 'text',
        text: 'S3 document',
        fileUrl: 'https://storage.example/preview',
      });
      expect(storageMock.getObjectBuffer).toHaveBeenCalledWith(
        'purchase-orders/po-1/notes.txt',
      );
    });

    it.each(['/uploads/notes.txt', '../../.env', 'files/../secret'])(
      'rejects local or traversing keys: %s',
      async (storageKey) => {
        mockDocVersionRepo.findOne.mockResolvedValue({
          storageKey,
          originalFileName: 'notes.txt',
        });
        await expect(
          service.previewDocument('po-1', 'doc-1'),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(storageMock.getObjectBuffer).not.toHaveBeenCalled();
      },
    );

    it('rejects oversized previews before downloading into the 1 GiB API container', async () => {
      storageMock.headObject.mockResolvedValue({
        exists: true,
        sizeBytes: 20 * 1024 * 1024,
      });
      await expect(
        service.previewDocument('po-1', 'doc-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(storageMock.getObjectBuffer).not.toHaveBeenCalled();
    });

    it('uses a direct signed URL for PDF instead of buffering it on EC2', async () => {
      mockDocVersionRepo.findOne.mockResolvedValue({
        storageKey: 'files/document.pdf',
        originalFileName: 'document.pdf',
      });
      await expect(
        service.previewDocument('po-1', 'doc-1'),
      ).resolves.toMatchObject({
        type: 'pdf',
        fileUrl: 'https://storage.example/preview',
      });
      expect(storageMock.getObjectBuffer).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    beforeEach(() => {
      mockPoRepo.findOne.mockResolvedValue(null);
    });

    it('should throw ConflictException if poCode already exists', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        poCode: 'PO-001',
      });

      await expect(
        service.create({
          poCode: 'PO-001',
          customerId: 'cust-1',
          customerNameSnapshot: 'Khách hàng A',
          receivedDate: '2030-01-01',
          deadline: '2030-01-15',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('should throw BadRequestException if deadline is in the past', async () => {
      await expect(
        service.create({
          poCode: 'PO-PAST',
          customerId: 'cust-1',
          customerNameSnapshot: 'Khách hàng A',
          receivedDate: '2020-01-01',
          deadline: '2020-01-05',
        }),
      ).rejects.toThrow(
        'Hạn hoàn thành (deadline) không được ở trong quá khứ.',
      );
    });

    it('should throw BadRequestException if deadline is on or before receivedDate', async () => {
      await expect(
        service.create({
          poCode: 'PO-INVALID',
          customerId: 'cust-1',
          customerNameSnapshot: 'Khách hàng A',
          receivedDate: '2030-01-10',
          deadline: '2030-01-05',
        }),
      ).rejects.toThrow('Hạn hoàn thành (deadline) phải sau ngày nhận PO.');
    });

    it('should create new PO with status draft, deadline and write an audit event', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce(null);
      mockCustomerRepo.findOne.mockResolvedValueOnce({ id: 'cust-1' });
      const now = new Date();
      const deadlineDate = new Date('2030-01-15');
      const mockCreatedPo = {
        id: 'po-100',
        poCode: 'PO-100',
        customerId: 'cust-1',
        customerNameSnapshot: 'Khách hàng A',
        receivedDate: new Date('2030-01-01'),
        deadline: deadlineDate,
        status: PoStatus.DRAFT,
        createdAt: now,
        updatedAt: now,
      };

      mockPoRepo.create.mockReturnValue(mockCreatedPo);
      mockPoRepo.save.mockResolvedValue(mockCreatedPo);
      mockPoDocRepo.find.mockResolvedValue([]);
      mockProductRepo.find.mockResolvedValue([]);

      mockPoRepo.findOne.mockResolvedValueOnce(mockCreatedPo);

      const result = await service.create(
        {
          poCode: 'PO-100',
          customerId: 'cust-1',
          customerNameSnapshot: 'Khách hàng A',
          receivedDate: '2030-01-01',
          deadline: '2030-01-15',
        },
        'user-1',
        ACTOR,
      );

      expect(result.poCode).toBe('PO-100');
      expect(result.status).toBe(PoStatus.DRAFT);
      expect(auditCalls()).toEqual([
        expect.objectContaining({
          aggregateType: 'PurchaseOrder',
          aggregateId: 'po-100',
          eventType: 'created',
          actorId: 'user-1',
          targetLabel: 'PO-100',
        }),
      ]);
      expect(auditCalls()[0].changes).toEqual(
        expect.arrayContaining([
          { fieldName: 'deadline', oldValue: null, newValue: '2030-01-15' },
        ]),
      );
    });

    it('should set customerId to null when customerNameSnapshot does not match any customer', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce(null);
      mockCustomerRepo.findOne.mockResolvedValueOnce(null);
      const now = new Date();
      const deadlineDate = new Date('2030-01-15');
      const mockCreatedPo = {
        id: 'po-101',
        poCode: 'PO-101',
        customerId: null,
        customerNameSnapshot: 'Khách hàng hoàn toàn mới',
        receivedDate: new Date('2030-01-01'),
        deadline: deadlineDate,
        status: PoStatus.DRAFT,
        createdAt: now,
        updatedAt: now,
      };

      mockPoRepo.create.mockReturnValue(mockCreatedPo);
      mockPoRepo.save.mockResolvedValue(mockCreatedPo);
      mockPoDocRepo.find.mockResolvedValue([]);
      mockProductRepo.find.mockResolvedValue([]);
      mockPoRepo.findOne.mockResolvedValueOnce(mockCreatedPo);

      const result = await service.create({
        poCode: 'PO-101',
        customerNameSnapshot: 'Khách hàng hoàn toàn mới',
        receivedDate: '2030-01-01',
        deadline: '2030-01-15',
      });

      expect(mockPoRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          customerId: null,
          customerNameSnapshot: 'Khách hàng hoàn toàn mới',
          deadline: expect.any(Date),
        }),
      );
      expect(result.poCode).toBe('PO-101');
    });
  });

  describe('updateStatus', () => {
    it('should reject step skipping from draft to closed', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        poCode: 'PO-001',
        status: PoStatus.DRAFT,
      });

      await expect(
        service.updateStatus('po-1', {
          status: PoStatus.CLOSED,
          reason: 'Lock PO',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should require a reason when transitioning to CLOSED or CANCELLED', async () => {
      mockPoRepo.findOne.mockResolvedValue({
        id: 'po-1',
        poCode: 'PO-001',
        status: PoStatus.IN_PROGRESS,
      });

      await expect(
        service.updateStatus('po-1', { status: PoStatus.CLOSED, reason: '' }),
      ).rejects.toThrow(
        'Chuyển trạng thái sang Đã khóa hoặc Đã hủy bắt buộc phải nhập lý do.',
      );
    });

    it('should transition in_progress to closed with valid reason', async () => {
      const mockPo = {
        id: 'po-1',
        poCode: 'PO-001',
        status: PoStatus.IN_PROGRESS,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      mockPoRepo.findOne.mockResolvedValue(mockPo);
      mockPoRepo.save.mockResolvedValue(mockPo);
      mockPoDocRepo.find.mockResolvedValue([]);
      mockProductRepo.find.mockResolvedValue([]);

      const result = await service.updateStatus('po-1', {
        status: PoStatus.CLOSED,
        reason: 'Đã hoàn thành kiểm định và sản xuất',
      });

      expect(mockPoRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: PoStatus.CLOSED }),
      );
      expect(result).toBeDefined();
    });

    it('should transition draft directly to in_progress', async () => {
      const mockPo = {
        id: 'po-1',
        poCode: 'PO-001',
        status: PoStatus.DRAFT,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      mockPoRepo.findOne.mockResolvedValue(mockPo);
      mockPoRepo.save.mockResolvedValue(mockPo);
      mockPoDocRepo.find.mockResolvedValue([]);
      mockProductRepo.find.mockResolvedValue([]);

      const result = await service.updateStatus('po-1', {
        status: PoStatus.IN_PROGRESS,
      });

      expect(mockPoRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: PoStatus.IN_PROGRESS }),
      );
      expect(result).toBeDefined();
    });
  });

  describe('update', () => {
    it('should block updates if PO is in CLOSED status', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        poCode: 'PO-001',
        status: PoStatus.CLOSED,
      });

      await expect(
        service.update('po-1', { note: 'Thay đổi ghi chú' }),
      ).rejects.toThrow('PO đã ở trạng thái Đã khóa');
    });

    it('should throw BadRequestException if update deadline is null or empty', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        poCode: 'PO-001',
        status: PoStatus.DRAFT,
        receivedDate: '2026-09-10',
        deadline: new Date('2026-10-01'),
      });

      await expect(
        service.update('po-1', { deadline: null as any }),
      ).rejects.toThrow(
        'Hạn hoàn thành (deadline) không được để trống hoặc mang giá trị null.',
      );
    });

    it('should throw BadRequestException if update deadline is on or before receivedDate', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        poCode: 'PO-001',
        status: PoStatus.DRAFT,
        receivedDate: '2026-09-10',
      });

      await expect(
        service.update('po-1', { deadline: '2026-09-05' }),
      ).rejects.toThrow('Hạn hoàn thành (deadline) phải sau ngày nhận PO.');
    });

    it('should allow updating deadline when deadline is after receivedDate', async () => {
      const mockPo = {
        id: 'po-1',
        poCode: 'PO-001',
        status: PoStatus.DRAFT,
        receivedDate: '2026-09-10',
        deadline: null,
      };
      mockPoRepo.findOne
        .mockResolvedValueOnce(mockPo)
        .mockResolvedValueOnce({ ...mockPo, deadline: new Date('2026-10-01') });
      mockPoRepo.save.mockResolvedValueOnce({
        ...mockPo,
        deadline: new Date('2026-10-01'),
      });
      mockPoDocRepo.find.mockResolvedValue([]);
      mockProductRepo.find.mockResolvedValue([]);

      const res = await service.update('po-1', { deadline: '2026-10-01' });
      expect(mockPoRepo.save).toHaveBeenCalled();
      expect(res.deadline).toEqual(new Date('2026-10-01'));
    });
  });

  describe('PO Products Management', () => {
    it('rejects creating a product without a deadline', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.DRAFT,
      });

      await expect(
        service.addProduct('po-1', {
          productCode: 'PROD-001',
          productName: 'Áo Polo',
        } as CreatePoProductDto),
      ).rejects.toThrow('Hạn giao (deadline) là bắt buộc khi tạo sản phẩm.');
    });

    it('rejects creating a product with a deadline in the past', async () => {
      await expect(
        service.addProduct('po-1', {
          productCode: 'PROD-PAST-DEADLINE',
          productName: 'Áo Polo',
          deadline: '2000-01-01',
        }),
      ).rejects.toThrow('Hạn giao sản phẩm không được là ngày trong quá khứ.');
    });

    it('should add product to PO if PO is active and productCode is unique', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.DRAFT,
      });
      mockProductRepo.findOne.mockResolvedValueOnce(null);
      const mockProduct = {
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        productCode: 'PROD-001',
        productName: 'Áo Polo',
        status: ProductStatus.DRAFT,
      };
      mockProductRepo.create.mockReturnValue(mockProduct);
      mockProductRepo.save.mockResolvedValue(mockProduct);

      const result = await service.addProduct('po-1', {
        productCode: 'PROD-001',
        productName: 'Áo Polo',
        deadline: '2999-12-23',
      });

      expect(result.productCode).toBe('PROD-001');
      expect(mockProductRepo.save).toHaveBeenCalled();
    });

    it('should add product using styleCode and styleId aliases', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.DRAFT,
      });
      mockProductRepo.findOne.mockResolvedValueOnce(null);
      const mockProduct = {
        id: 'prod-2',
        purchaseOrderId: 'po-1',
        sourceStyleId: 'd9b2d63d-a233-4f9e-a89e-2938804918e7',
        productCode: 'STYLE-002',
        productName: 'Áo T-Shirt',
        materialNote: 'Đỏ',
        status: ProductStatus.DRAFT,
      };
      mockProductRepo.create.mockReturnValue(mockProduct);
      mockProductRepo.save.mockResolvedValue(mockProduct);

      const result = await service.addProduct('po-1', {
        styleCode: 'STYLE-002',
        styleId: 'd9b2d63d-a233-4f9e-a89e-2938804918e7',
        colorName: 'Đỏ',
        productName: 'Áo T-Shirt',
        deadline: '2999-12-23',
      });

      expect(mockProductRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          productCode: 'STYLE-002',
          sourceStyleId: 'd9b2d63d-a233-4f9e-a89e-2938804918e7',
          materialNote: 'Đỏ',
        }),
      );
      expect(result.productCode).toBe('STYLE-002');
    });

    it('stamps importedAt/importedBy on the product when created from a source style', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.DRAFT,
      });
      mockProductRepo.findOne.mockResolvedValueOnce(null);
      mockProductRepo.create.mockImplementation((v: any) => v);
      mockProductRepo.save.mockImplementation((v: any) =>
        Promise.resolve({ id: 'prod-3', ...v }),
      );

      await service.addProduct(
        'po-1',
        {
          productCode: 'PROD-003',
          productName: 'Áo Polo',
          sourceStyleId: 'd9b2d63d-a233-4f9e-a89e-2938804918e7',
          deadline: '2999-12-23',
        },
        'user-42',
      );

      expect(mockProductRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          importedBy: 'user-42',
          importedAt: expect.any(Date),
        }),
      );
    });

    it('clones a Style document into its own Document/DocumentVersion instead of linking the same documentId — editing the product copy must not touch the Style original', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.DRAFT,
      });
      mockProductRepo.findOne.mockResolvedValueOnce(null);
      mockProductRepo.create.mockImplementation((v: any) => v);
      mockProductRepo.save.mockImplementation((v: any) =>
        Promise.resolve({ id: 'prod-4', ...v }),
      );

      mockStyleDocuments = [
        { documentId: 'style-doc-1', purpose: DocumentPurpose.FIT_ATTACHMENT },
      ];
      mockSourceDocumentsById['style-doc-1'] = {
        id: 'style-doc-1',
        documentCode: 'DOC-001',
        title: 'Tech pack',
        currentVersionId: 'style-version-1',
      };
      mockSourceVersionsById['style-version-1'] = {
        id: 'style-version-1',
        originalFileName: 'techpack.pdf',
        storageKey: 'styles/style-1/documents/techpack.pdf',
        mimeType: 'application/pdf',
        byteSize: 2048,
        sha256: null,
        status: 'ready',
      };

      await service.addProduct(
        'po-1',
        {
          productCode: 'PROD-004',
          productName: 'Áo Polo',
          sourceStyleId: 'd9b2d63d-a233-4f9e-a89e-2938804918e7',
          deadline: '2999-12-23',
        },
        'user-1',
      );

      // Một Document/DocumentVersion MỚI phải được tạo — không phải link
      // thẳng documentId 'style-doc-1' của Style.
      expect(txDocRepoMock.save).toHaveBeenCalledWith(
        expect.not.objectContaining({ id: 'style-doc-1' }),
      );
      // storageKey của bản clone phải KHÁC storageKey nguồn — hai
      // DocumentVersion không được phép trỏ cùng một key (unique constraint),
      // và bản sao phải là một object S3 độc lập thật sự.
      expect(txVersionRepoMock.save).toHaveBeenCalledWith(
        expect.objectContaining({
          storageKey: expect.stringMatching(
            /^purchase-orders\/po-1\/products\/[^/]+\/documents\/imported-from-style\/[0-9a-f-]+\.pdf$/,
          ),
          versionNo: 1,
        }),
      );
      expect(txVersionRepoMock.save).toHaveBeenCalledWith(
        expect.not.objectContaining({
          id: 'style-version-1',
          storageKey: 'styles/style-1/documents/techpack.pdf',
        }),
      );

      // Object S3 nguồn phải được copy sang key mới trước khi lưu
      // DocumentVersion trỏ vào key đó.
      expect(storageMock.copyObject).toHaveBeenCalledWith(
        'styles/style-1/documents/techpack.pdf',
        expect.stringMatching(
          /^purchase-orders\/po-1\/products\/[^/]+\/documents\/imported-from-style\/[0-9a-f-]+\.pdf$/,
        ),
      );

      // Link tới sản phẩm phải trỏ vào Document MỚI (doc-1, do txDocRepoMock
      // trả về), có traceability về documentId gốc của Style qua
      // sourceStyleDocumentId, không phải sourcePoDocument.
      expect(txProductDocRepoMock.save).toHaveBeenCalledWith(
        expect.objectContaining({
          documentId: 'doc-1',
          sourceStyleDocumentId: 'style-doc-1',
          sourcePoDocument: false,
        }),
      );
    });

    it('skips document cloning entirely when copyDocuments is explicitly false', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.DRAFT,
      });
      mockProductRepo.findOne.mockResolvedValueOnce(null);
      mockProductRepo.create.mockImplementation((v: any) => v);
      mockProductRepo.save.mockImplementation((v: any) =>
        Promise.resolve({ id: 'prod-5', ...v }),
      );

      mockStyleDocuments = [
        { documentId: 'style-doc-1', purpose: DocumentPurpose.FIT_ATTACHMENT },
      ];
      mockSourceDocumentsById['style-doc-1'] = {
        id: 'style-doc-1',
        documentCode: 'DOC-001',
        title: 'Tech pack',
        currentVersionId: 'style-version-1',
      };
      mockSourceVersionsById['style-version-1'] = {
        id: 'style-version-1',
        originalFileName: 'techpack.pdf',
        storageKey: 'styles/style-1/documents/techpack.pdf',
        mimeType: 'application/pdf',
        byteSize: 2048,
        sha256: null,
        status: 'ready',
      };

      await service.addProduct(
        'po-1',
        {
          productCode: 'PROD-005',
          productName: 'Áo Polo',
          sourceStyleId: 'd9b2d63d-a233-4f9e-a89e-2938804918e7',
          deadline: '2999-12-23',
          importOptions: { copyDocuments: false },
        },
        'user-1',
      );

      expect(txDocRepoMock.save).not.toHaveBeenCalled();
      expect(txProductDocRepoMock.save).not.toHaveBeenCalled();
    });

    it('should block adding product if PO is CLOSED', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.CLOSED,
      });

      await expect(
        service.addProduct('po-1', {
          productCode: 'PROD-001',
          productName: 'Áo Polo',
          deadline: '2999-12-23',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('Product Color/Size Management — productColorId stability', () => {
    const baseProduct = {
      id: 'prod-1',
      purchaseOrderId: 'po-1',
      productCode: 'PROD-001',
      productName: 'Áo Polo',
      status: ProductStatus.DRAFT,
    };

    beforeEach(() => {
      mockProductRepo.findOne.mockResolvedValue({ ...baseProduct });
      mockProductRepo.save.mockImplementation((v: any) =>
        Promise.resolve({ ...baseProduct, ...v }),
      );
    });

    it('keeps the existing productColorId when a color is updated by id, instead of deleting and recreating it', async () => {
      mockExistingColors = [
        {
          id: 'color-existing-1',
          productId: 'prod-1',
          colorName: 'Đen',
          orderIndex: 0,
        },
      ];

      await service.updateProduct('po-1', 'prod-1', {
        colors: [
          {
            id: 'color-existing-1',
            colorName: 'Đen (đổi tên)',
            sizes: [{ sizeLabel: 'M', quantity: 10 }],
          },
        ],
      });

      // save() phải nhận đúng entity đang có id cũ — chứng minh đây là UPDATE
      // tại chỗ, không phải tạo record mới.
      expect(txColorRepoMock.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'color-existing-1',
          colorName: 'Đen (đổi tên)',
        }),
      );
      // Không có màu nào bị xóa — vẫn còn nguyên trong danh sách gửi lên.
      expect(txColorRepoMock.delete).not.toHaveBeenCalled();
    });

    it('updates one color ratio independently without altering other colors ratios, and stores null when ratio is empty', async () => {
      mockExistingColors = [
        {
          id: 'color-1',
          productId: 'prod-1',
          colorName: 'Đen',
          ratio: '1:2:1',
          orderIndex: 0,
        },
        {
          id: 'color-2',
          productId: 'prod-1',
          colorName: 'Trắng',
          ratio: '2:1',
          orderIndex: 1,
        },
      ];

      await service.updateProduct('po-1', 'prod-1', {
        colors: [
          {
            id: 'color-1',
            colorName: 'Đen',
            ratio: '3:1',
            sizes: [{ sizeLabel: 'M', quantity: 10 }],
          },
          {
            id: 'color-2',
            colorName: 'Trắng',
            ratio: '2:1',
            sizes: [{ sizeLabel: 'S', quantity: 5 }],
          },
          {
            colorName: 'Xanh',
            ratio: '   ',
            sizes: [{ sizeLabel: 'L', quantity: 8 }],
          },
        ],
      });

      expect(txColorRepoMock.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'color-1',
          colorName: 'Đen',
          ratio: '3:1',
        }),
      );
      expect(txColorRepoMock.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'color-2',
          colorName: 'Trắng',
          ratio: '2:1',
        }),
      );
      expect(txColorRepoMock.save).toHaveBeenCalledWith(
        expect.objectContaining({
          colorName: 'Xanh',
          ratio: null,
        }),
      );
    });

    it('updates only targeted color ratios via colorRatios without deleting sizes or concurrently added colors', async () => {
      mockExistingColors = [
        {
          id: 'color-1',
          productId: 'prod-1',
          colorName: 'Đen',
          ratio: '1:2:1',
          orderIndex: 0,
        },
        {
          id: 'color-2',
          productId: 'prod-1',
          colorName: 'Trắng',
          ratio: null,
          orderIndex: 1,
        },
        {
          id: 'color-concurrent',
          productId: 'prod-1',
          colorName: 'Đỏ (người khác vừa thêm)',
          ratio: '4:1',
          orderIndex: 2,
        },
      ];
      mockExistingColorSizes = [
        { productColorId: 'color-1', sizeLabel: 'M', quantity: 99 },
        { productColorId: 'color-2', sizeLabel: 'L', quantity: 50 },
        { productColorId: 'color-concurrent', sizeLabel: 'S', quantity: 30 },
      ];

      await service.updateProduct(
        'po-1',
        'prod-1',
        {
          productName: 'Áo Polo Cập Nhật',
          colorRatios: [{ id: 'color-2', ratio: '  2:2:1  ' }],
        },
        'user-1',
        { userId: 'user-1', username: 'tester' } as any,
      );

      expect(txColorRepoMock.save).toHaveBeenCalledTimes(1);
      expect(txColorRepoMock.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'color-2',
          colorName: 'Trắng',
          ratio: '2:2:1',
          orderIndex: 1,
        }),
      );
      expect(txColorRepoMock.delete).not.toHaveBeenCalled();
      expect(txColorSizeRepoMock.delete).not.toHaveBeenCalled();
      expect(txColorSizeRepoMock.save).not.toHaveBeenCalled();
      expect(mockAuditService.recordEntityChange).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          changes: expect.arrayContaining([
            {
              fieldName: 'Trắng::ratio',
              oldValue: null,
              newValue: '2:2:1',
            },
          ]),
        }),
      );
    });

    it('rejects colorRatios when a target color was deleted concurrently or when combined with colors', async () => {
      mockExistingColors = [
        {
          id: 'color-1',
          productId: 'prod-1',
          colorName: 'Đen',
          ratio: '1:2:1',
          orderIndex: 0,
        },
      ];

      await expect(
        service.updateProduct('po-1', 'prod-1', {
          colorRatios: [{ id: 'color-deleted', ratio: '2:1' }],
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.updateProduct('po-1', 'prod-1', {
          colors: [
            {
              id: 'color-1',
              colorName: 'Đen',
              sizes: [{ sizeLabel: 'M', quantity: 10 }],
            },
          ],
          colorRatios: [{ id: 'color-1', ratio: '2:1' }],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('creates a brand-new color when the incoming entry has no id (or an id that does not match any existing row)', async () => {
      mockExistingColors = [];

      await service.updateProduct('po-1', 'prod-1', {
        colors: [
          {
            colorName: 'Trắng',
            sizes: [{ sizeLabel: 'S', quantity: 5 }],
          },
        ],
      });

      expect(txColorRepoMock.save).toHaveBeenCalledWith(
        expect.objectContaining({ colorName: 'Trắng' }),
      );
    });

    it('deletes a color that was removed from the submitted list', async () => {
      mockExistingColors = [
        {
          id: 'color-to-remove',
          productId: 'prod-1',
          colorName: 'Xanh',
          orderIndex: 0,
        },
      ];

      await service.updateProduct('po-1', 'prod-1', { colors: [] });

      expect(txColorRepoMock.delete).toHaveBeenCalledWith({
        id: In(['color-to-remove']),
      });
    });

    it('rejects duplicate color names in the same submission with a BadRequestException, not a raw DB unique-violation', async () => {
      mockExistingColors = [];

      await expect(
        service.updateProduct('po-1', 'prod-1', {
          colors: [
            { colorName: 'Đen', sizes: [{ sizeLabel: 'S', quantity: 1 }] },
            { colorName: 'Đen', sizes: [{ sizeLabel: 'M', quantity: 1 }] },
          ],
        }),
      ).rejects.toThrow(BadRequestException);

      expect(txColorRepoMock.save).not.toHaveBeenCalled();
    });

    it('rejects duplicate size labels within the same color with a BadRequestException', async () => {
      mockExistingColors = [];

      await expect(
        service.updateProduct('po-1', 'prod-1', {
          colors: [
            {
              colorName: 'Đen',
              sizes: [
                { sizeLabel: 'S', quantity: 1 },
                { sizeLabel: 'S', quantity: 2 },
              ],
            },
          ],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects a color name that is only whitespace, even though it is a non-empty string', async () => {
      mockExistingColors = [];

      await expect(
        service.updateProduct('po-1', 'prod-1', {
          colors: [{ colorName: '   ', sizes: [] }],
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('updateDocumentPurpose', () => {
    it('should update document purpose and save link', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        poCode: 'PO-001',
        status: PoStatus.DRAFT,
      });
      const mockLink = {
        purchaseOrderId: 'po-1',
        documentId: 'doc-1',
        purpose: DocumentPurpose.PO_ORIGINAL,
      };
      mockPoDocRepo.findOne.mockResolvedValueOnce(mockLink);
      mockPoDocRepo.save.mockResolvedValueOnce({
        ...mockLink,
        purpose: DocumentPurpose.SAMPLE_IMAGE,
      });

      // findOne mock
      jest.spyOn(service, 'findOne').mockResolvedValueOnce({
        id: 'po-1',
        poCode: 'PO-001',
      } as any);

      const result = await service.updateDocumentPurpose(
        'po-1',
        'doc-1',
        DocumentPurpose.SAMPLE_IMAGE,
        'user-1',
      );

      expect(mockLink.purpose).toBe(DocumentPurpose.SAMPLE_IMAGE);
      expect(mockPoDocRepo.save).toHaveBeenCalledWith(mockLink);
      expect(result.id).toBe('po-1');
    });

    it('should reject update if PO is CLOSED', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.CLOSED,
      });

      await expect(
        service.updateDocumentPurpose(
          'po-1',
          'doc-1',
          DocumentPurpose.SAMPLE_IMAGE,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject update if PO is CANCELLED', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.CANCELLED,
      });

      await expect(
        service.updateDocumentPurpose(
          'po-1',
          'doc-1',
          DocumentPurpose.SAMPLE_IMAGE,
        ),
      ).rejects.toThrow(
        'Đơn hàng PO đã hủy, không thể thay đổi phân loại tài liệu.',
      );
    });
  });

  describe('Cancelled PO invariant protection', () => {
    it('should block updates if PO is CANCELLED', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        poCode: 'PO-001',
        status: PoStatus.CANCELLED,
      });

      await expect(
        service.update('po-1', { note: 'Thay đổi ghi chú' }),
      ).rejects.toThrow('Đơn hàng PO đã hủy, không thể chỉnh sửa thông tin.');
    });

    it('should block adding product if PO is CANCELLED', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.CANCELLED,
      });

      await expect(
        service.addProduct('po-1', {
          productCode: 'PROD-001',
          productName: 'Áo Polo',
          deadline: '2999-12-23',
        }),
      ).rejects.toThrow('Đơn hàng PO đã hủy, không thể thêm sản phẩm mới.');
    });

    it('should block presigning a document upload if PO is CANCELLED', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.CANCELLED,
      });

      await expect(
        service.presignDocument('po-1', {
          fileName: 'test.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 4,
          purpose: DocumentPurpose.OTHER,
        }),
      ).rejects.toThrow('Đơn hàng PO đã hủy, không thể tải lên tài liệu mới.');
    });

    it('should block confirming a document upload if PO is CANCELLED', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.CANCELLED,
      });

      await expect(
        service.confirmDocument('po-1', 'user-1', {
          objectKey: 'purchase-orders/po-1/documents/other/x.pdf',
          fileName: 'test.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 4,
          purpose: DocumentPurpose.OTHER,
        }),
      ).rejects.toThrow('Đơn hàng PO đã hủy, không thể tải lên tài liệu mới.');
    });
  });

  describe('presignDocument', () => {
    it('rejects a file whose extension is not in the PO allowlist', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.DRAFT,
      });

      await expect(
        service.presignDocument('po-1', {
          fileName: 'payload.exe',
          mimeType: 'application/pdf',
          sizeBytes: 4,
          purpose: DocumentPurpose.OTHER,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('builds an object key scoped to the PO and purpose, and returns the presigned PUT url', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.DRAFT,
      });

      const result = await service.presignDocument('po-1', {
        fileName: 'contract.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
        purpose: DocumentPurpose.PO_ORIGINAL,
      });

      expect(result.objectKey).toMatch(
        /^purchase-orders\/po-1\/documents\/po_original\/[0-9a-f-]+\.pdf$/,
      );
      expect(result.uploadUrl).toBe('https://s3.example/put');
      expect(storageMock.getPresignedPutUrl).toHaveBeenCalledWith(
        result.objectKey,
        'application/pdf',
        expect.any(Number),
      );
    });
  });

  describe('confirmDocument', () => {
    const confirmDto = {
      objectKey: 'purchase-orders/po-1/documents/other/x.pdf',
      fileName: 'x.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 13,
      purpose: DocumentPurpose.OTHER,
    };

    it('throws if the object was not actually uploaded to S3', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.DRAFT,
      });
      storageMock.headObject.mockResolvedValueOnce({ exists: false });

      await expect(
        service.confirmDocument('po-1', 'user-1', confirmDto),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws if the uploaded bytes fail the magic-bytes check for the declared extension', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.DRAFT,
      });
      storageMock.getObjectHead.mockResolvedValueOnce(
        Buffer.from('not actually a pdf'),
      );

      await expect(
        service.confirmDocument('po-1', 'user-1', confirmDto),
      ).rejects.toThrow(BadRequestException);
      expect(txDocRepoMock.save).not.toHaveBeenCalled();
    });

    it('creates document, version and PO link inside one transaction, resolving a fresh presigned URL', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.DRAFT,
      });

      const result = await service.confirmDocument(
        'po-1',
        'user-1',
        confirmDto,
      );

      expect(txDocRepoMock.save).toHaveBeenCalled();
      expect(txVersionRepoMock.save).toHaveBeenCalledWith(
        expect.objectContaining({ storageKey: confirmDto.objectKey }),
      );
      expect(txPoDocRepoMock.save).toHaveBeenCalledWith(
        expect.objectContaining({
          purchaseOrderId: 'po-1',
          purpose: DocumentPurpose.OTHER,
        }),
      );
      expect(result.fileUrl).toBe('https://s3.example/get');
    });
  });

  describe('validateFileMagicBytes', () => {
    it('should accept valid PDF magic bytes', () => {
      const validPdf = Buffer.from('%PDF-1.5 test');
      expect(() =>
        service.validateFileMagicBytes('.pdf', validPdf),
      ).not.toThrow();
    });

    it('should reject fake PDF without %PDF header', () => {
      const fakePdf = Buffer.from('MZ\x90\x00 executable payload');
      expect(() => service.validateFileMagicBytes('.pdf', fakePdf)).toThrow(
        'Tệp không phải là định dạng PDF hợp lệ (chữ ký magic bytes không khớp).',
      );
    });

    it('should accept valid PNG signature', () => {
      const validPng = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00,
      ]);
      expect(() =>
        service.validateFileMagicBytes('.png', validPng),
      ).not.toThrow();
    });

    it('should reject fake PNG signature', () => {
      const fakePng = Buffer.from('not a png');
      expect(() => service.validateFileMagicBytes('.png', fakePng)).toThrow(
        'Tệp không phải là định dạng PNG hợp lệ (chữ ký magic bytes không khớp).',
      );
    });

    it('should accept valid JPEG header', () => {
      const validJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
      expect(() =>
        service.validateFileMagicBytes('.jpg', validJpg),
      ).not.toThrow();
    });

    it('should reject fake JPEG header', () => {
      const fakeJpg = Buffer.from('fake jpg');
      expect(() => service.validateFileMagicBytes('.jpg', fakeJpg)).toThrow(
        'Tệp không phải là định dạng JPEG/JPG hợp lệ (chữ ký magic bytes không khớp).',
      );
    });

    it('should accept valid DOCX / XLSX ZIP signature PK', () => {
      const validZip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]);
      expect(() =>
        service.validateFileMagicBytes('.docx', validZip),
      ).not.toThrow();
      expect(() =>
        service.validateFileMagicBytes('.xlsx', validZip),
      ).not.toThrow();
    });

    it('should reject fake DOCX without PK header', () => {
      const fakeDocx = Buffer.from('fake docx');
      expect(() => service.validateFileMagicBytes('.docx', fakeDocx)).toThrow(
        'Tệp không phải là định dạng .DOCX hợp lệ (chữ ký magic bytes không khớp).',
      );
    });

    it('should reject text file containing disguised <script> tag', () => {
      const maliciousTxt = Buffer.from('Hello world <script>alert(1)</script>');
      expect(() =>
        service.validateFileMagicBytes('.txt', maliciousTxt),
      ).toThrow('Tệp văn bản ".txt" chứa mã HTML/Script không được phép.');
    });

    it('should reject text file containing null bytes', () => {
      const binaryTxt = Buffer.from('Binary\x00data');
      expect(() => service.validateFileMagicBytes('.txt', binaryTxt)).toThrow(
        'Tệp văn bản ".txt" chứa ký tự nhị phân không hợp lệ.',
      );
    });

    it('should accept clean text / CSV file', () => {
      const cleanCsv = Buffer.from('col1,col2,col3\nval1,val2,val3');
      expect(() =>
        service.validateFileMagicBytes('.csv', cleanCsv),
      ).not.toThrow();
    });
  });

  describe('presignProductDocument', () => {
    it('rejects a file whose extension is not in the PO allowlist', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        status: ProductStatus.DRAFT,
      });

      await expect(
        service.presignProductDocument('po-1', 'prod-1', {
          fileName: 'payload.exe',
          mimeType: 'application/pdf',
          sizeBytes: 4,
          purpose: DocumentPurpose.OTHER,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects when the product is CLOSED', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        status: ProductStatus.CLOSED,
      });

      await expect(
        service.presignProductDocument('po-1', 'prod-1', {
          fileName: 'contract.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 4,
          purpose: DocumentPurpose.OTHER,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('builds an object key scoped to the PO + product + purpose, and returns the presigned PUT url', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        status: ProductStatus.DRAFT,
      });

      const result = await service.presignProductDocument('po-1', 'prod-1', {
        fileName: 'techpack.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
        purpose: DocumentPurpose.TECH_PACK,
      });

      expect(result.objectKey).toMatch(
        /^purchase-orders\/po-1\/products\/prod-1\/documents\/tech_pack\/[0-9a-f-]+\.pdf$/,
      );
      expect(result.uploadUrl).toBe('https://s3.example/put');
    });
  });

  describe('confirmProductDocument', () => {
    const confirmDto = {
      objectKey: 'purchase-orders/po-1/products/prod-1/documents/other/x.pdf',
      fileName: 'x.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 13,
      purpose: DocumentPurpose.OTHER,
    };

    it('throws if the object was not actually uploaded to S3', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        status: ProductStatus.DRAFT,
      });
      storageMock.headObject.mockResolvedValueOnce({ exists: false });

      await expect(
        service.confirmProductDocument('po-1', 'prod-1', 'user-1', confirmDto),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws if the uploaded bytes fail the magic-bytes check', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        status: ProductStatus.DRAFT,
      });
      storageMock.getObjectHead.mockResolvedValueOnce(
        Buffer.from('not actually a pdf'),
      );

      await expect(
        service.confirmProductDocument('po-1', 'prod-1', 'user-1', confirmDto),
      ).rejects.toThrow(BadRequestException);
      expect(txDocRepoMock.save).not.toHaveBeenCalled();
    });

    it('creates document, version and a PRODUCT-scoped link (not a PO-level link) in one transaction', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        status: ProductStatus.DRAFT,
      });

      const result = await service.confirmProductDocument(
        'po-1',
        'prod-1',
        'user-1',
        confirmDto,
      );

      expect(txDocRepoMock.save).toHaveBeenCalled();
      expect(txVersionRepoMock.save).toHaveBeenCalledWith(
        expect.objectContaining({ storageKey: confirmDto.objectKey }),
      );
      expect(txProductDocRepoMock.save).toHaveBeenCalledWith(
        expect.objectContaining({
          productId: 'prod-1',
          purpose: DocumentPurpose.OTHER,
          sourcePoDocument: false,
        }),
      );
      // Regression guard: this is a product-scoped upload, it must not also
      // create a PurchaseOrderDocument (PO-level) link.
      expect(txPoDocRepoMock.save).not.toHaveBeenCalled();
      expect(result.fileUrl).toBe('https://s3.example/get');
      expect(result.productId).toBe('prod-1');
    });
  });

  describe('confirmProductDocumentVersion', () => {
    const confirmDto = {
      objectKey: 'purchase-orders/po-1/products/prod-1/documents/other/y.pdf',
      fileName: 'y.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 13,
      purpose: DocumentPurpose.OTHER,
      changeReason: 'Khách yêu cầu thay đổi',
    };

    it('accepts changeReason and optional evidence through the strict API validation pipe', async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });
      const dto = await pipe.transform(
        {
          ...confirmDto,
          evidenceObjectKey:
            'purchase-orders/po-1/products/prod-1/documents/other/evidence.png',
          evidenceFileName: 'evidence.png',
          evidenceMimeType: 'image/png',
        },
        { type: 'body', metatype: ConfirmPoDocumentVersionDto },
      );

      expect(dto).toMatchObject({
        changeReason: 'Khách yêu cầu thay đổi',
        evidenceFileName: 'evidence.png',
      });
    });

    it('throws if the document is not linked to this product', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        status: ProductStatus.DRAFT,
      });
      mockGenericRepo.findOne.mockResolvedValueOnce(null); // productDocRepo link lookup

      await expect(
        service.confirmProductDocumentVersion(
          'po-1',
          'prod-1',
          'doc-1',
          'user-1',
          confirmDto,
        ),
      ).rejects.toThrow('Tài liệu không thuộc sản phẩm này.');
    });

    it('rejects a version when the uploaded file size differs from the confirmation', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        status: ProductStatus.DRAFT,
      });
      mockGenericRepo.findOne.mockResolvedValueOnce({
        productId: 'prod-1',
        documentId: 'doc-1',
        purpose: DocumentPurpose.OTHER,
      });
      mockDocRepo.findOne.mockResolvedValueOnce({
        id: 'doc-1',
        title: 'x.pdf',
      });
      storageMock.headObject.mockResolvedValueOnce({
        exists: true,
        sizeBytes: 99,
      });

      await expect(
        service.confirmProductDocumentVersion(
          'po-1',
          'prod-1',
          'doc-1',
          'user-1',
          confirmDto,
        ),
      ).rejects.toThrow('Dung lượng tệp phiên bản không khớp');
    });

    it('appends a new version with an incremented versionNo', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        status: ProductStatus.DRAFT,
      });
      mockGenericRepo.findOne.mockResolvedValueOnce({
        productId: 'prod-1',
        documentId: 'doc-1',
        purpose: DocumentPurpose.OTHER,
        sourcePoDocument: false,
        linkedAt: new Date('2026-01-01'),
      });
      mockDocRepo.findOne.mockResolvedValueOnce({
        id: 'doc-1',
        documentCode: 'DOC-1',
        title: 'x.pdf',
      });
      mockDocVersionRepo.find.mockResolvedValueOnce([
        { id: 'v1', versionNo: 1, documentId: 'doc-1' },
      ]);

      const result = await service.confirmProductDocumentVersion(
        'po-1',
        'prod-1',
        'doc-1',
        'user-1',
        confirmDto,
      );

      expect(txVersionRepoMock.save).toHaveBeenCalledWith(
        expect.objectContaining({
          documentId: 'doc-1',
          versionNo: 2,
          changeReason: 'Khách yêu cầu thay đổi',
        }),
      );
      expect(result.currentVersionNo).toBe(2);
      expect(result.versions).toHaveLength(2);
    });

    it('stores optional image evidence on the new version', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        status: ProductStatus.DRAFT,
      });
      mockGenericRepo.findOne.mockResolvedValueOnce({
        productId: 'prod-1',
        documentId: 'doc-1',
        purpose: DocumentPurpose.OTHER,
      });
      mockDocRepo.findOne.mockResolvedValueOnce({
        id: 'doc-1',
        title: 'x.pdf',
      });
      mockDocVersionRepo.find.mockResolvedValueOnce([
        { id: 'v1', versionNo: 1, documentId: 'doc-1' },
      ]);
      storageMock.getObjectHead
        // appendDocumentVersion reads the primary and evidence signatures in
        // parallel; primary-file validation is queued first.
        .mockResolvedValueOnce(Buffer.from('%PDF-1.5 test'))
        .mockResolvedValueOnce(
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        );

      await service.confirmProductDocumentVersion(
        'po-1',
        'prod-1',
        'doc-1',
        'user-1',
        {
          ...confirmDto,
          evidenceObjectKey:
            'purchase-orders/po-1/products/prod-1/documents/other/evidence.png',
          evidenceFileName: 'evidence.png',
          evidenceMimeType: 'image/png',
        },
      );

      expect(txVersionRepoMock.save).toHaveBeenCalledWith(
        expect.objectContaining({
          changeReason: 'Khách yêu cầu thay đổi',
          evidenceFileName: 'evidence.png',
          evidenceMimeType: 'image/png',
        }),
      );
    });

    it('updates the same shared document from the PO', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        status: PoStatus.DRAFT,
      });
      mockPoDocRepo.findOne.mockResolvedValueOnce({
        purchaseOrderId: 'po-1',
        documentId: 'doc-1',
        purpose: DocumentPurpose.OTHER,
      });
      mockDocRepo.findOne.mockResolvedValueOnce({
        id: 'doc-1',
        title: 'x.pdf',
      });
      mockDocVersionRepo.find.mockResolvedValueOnce([
        { id: 'v1', versionNo: 1, documentId: 'doc-1' },
      ]);

      const result = await service.confirmPoDocumentVersion(
        'po-1',
        'doc-1',
        'user-1',
        {
          ...confirmDto,
          objectKey: 'purchase-orders/po-1/documents/other/y.pdf',
        },
      );

      expect(txVersionRepoMock.save).toHaveBeenCalledWith(
        expect.objectContaining({ documentId: 'doc-1', versionNo: 2 }),
      );
      expect(result.documentId).toBe('doc-1');
      expect(result.currentVersionNo).toBe(2);
    });

    it('shows the shared version reason and evidence in the PO document list', async () => {
      mockPoDocRepo.findAndCount.mockResolvedValueOnce([
        [
          {
            purchaseOrderId: 'po-1',
            documentId: 'doc-1',
            purpose: DocumentPurpose.OTHER,
            linkedAt: new Date('2026-01-01'),
          },
        ],
        1,
      ]);
      mockDocRepo.find.mockResolvedValueOnce([
        { id: 'doc-1', title: 'x.pdf', currentVersionId: 'v2' },
      ]);
      mockDocVersionRepo.find.mockResolvedValueOnce([
        {
          id: 'v2',
          documentId: 'doc-1',
          versionNo: 2,
          originalFileName: 'y.pdf',
          storageKey:
            'purchase-orders/po-1/products/prod-1/documents/other/y.pdf',
          byteSize: 13,
          changeReason: 'Khách yêu cầu thay đổi',
          evidenceStorageKey:
            'purchase-orders/po-1/products/prod-1/documents/other/evidence.png',
          evidenceFileName: 'evidence.png',
          uploadedAt: new Date('2026-01-02'),
        },
      ]);

      const result = await service.getDocuments('po-1');

      expect(result.items[0]).toMatchObject({
        documentId: 'doc-1',
        currentVersionNo: 2,
        fileName: 'y.pdf',
        versions: [
          expect.objectContaining({
            changeReason: 'Khách yêu cầu thay đổi',
            evidenceFileName: 'evidence.png',
            evidenceUrl: 'https://s3.example/get',
          }),
        ],
      });
    });
  });

  describe('saveProductOperationSteps', () => {
    it('assigns order_index from the submitted array position, even when grouped steps carry duplicate per-group client orderIndex values', async () => {
      // Regression test: order_index has a UNIQUE(product_id, order_index) DB
      // constraint. A nested/grouped steps UI naturally numbers each group's
      // children starting back at 0 — if the service trusted step.orderIndex
      // as-is, two groups' first child would collide and the save would 500.
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        status: ProductStatus.DRAFT,
      });

      const dto = {
        steps: [
          { stepName: 'Group A', isGroup: true, orderIndex: 0 },
          { stepName: 'A - step 1', orderIndex: 0 },
          { stepName: 'Group B', isGroup: true, orderIndex: 1 },
          { stepName: 'B - step 1', orderIndex: 0 },
        ],
      } as any;

      const result = await service.saveProductOperationSteps(
        'po-1',
        'prod-1',
        dto,
        ACTOR,
      );

      expect(result.map((s: any) => s.orderIndex)).toEqual([0, 1, 2, 3]);
    });

    it('persists cmBaseDays onto the product when provided', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        status: ProductStatus.DRAFT,
        as3bCmBaseDays: 30,
      });

      await service.saveProductOperationSteps(
        'po-1',
        'prod-1',
        { steps: [], cmBaseDays: 45 } as any,
        ACTOR,
      );

      expect(mockProductRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ as3bCmBaseDays: 45 }),
      );
    });

    it('rejects when the product is CLOSED', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        status: ProductStatus.CLOSED,
      });

      await expect(
        service.saveProductOperationSteps('po-1', 'prod-1', {
          steps: [],
        } as any),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('SaveProductOperationStepsDto whitelist validation (regression)', () => {
    // Regression test for a bug where `steps` had no class-validator
    // decorators at all, so the app's global ValidationPipe
    // ({ whitelist: true, forbidNonWhitelisted: true }, see src/main.ts)
    // rejected every request with "property steps should not exist" —
    // the save-operation-steps endpoint was completely unusable.
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });

    it('accepts a well-formed nested steps array without stripping it', async () => {
      const body = {
        steps: [
          { stepName: 'Group A', isGroup: true },
          { stepName: 'A - step 1', parentStepId: undefined },
        ],
        cmBaseDays: 30,
      };

      const result = await pipe.transform(body, {
        type: 'body',
        metatype: SaveProductOperationStepsDto,
      });

      expect(result).toBeInstanceOf(SaveProductOperationStepsDto);
      expect(result.steps).toHaveLength(2);
      expect(result.steps[0].stepName).toBe('Group A');
    });

    it('rejects cmBaseDays of 0 with a clean validation error instead of a DB check-constraint 500', async () => {
      const body = { steps: [], cmBaseDays: 0 };

      await expect(
        pipe.transform(body, {
          type: 'body',
          metatype: SaveProductOperationStepsDto,
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('createProductSampleRound', () => {
    // mapProductSampleImages() re-queries images via createQueryBuilder after
    // the transaction commits (to attach a presigned URL per image) — stub
    // that chain to return whatever raw rows the scenario needs.
    const mockSampleImageQuery = (rows: any[]) => {
      const builder: any = {};
      [
        'innerJoin',
        'where',
        'andWhere',
        'select',
        'addSelect',
        'orderBy',
      ].forEach((method) => {
        builder[method] = jest.fn().mockReturnValue(builder);
      });
      builder.getRawMany = jest.fn().mockResolvedValue(rows);
      builder.getRawOne = jest.fn().mockResolvedValue(rows[0] ?? null);
      mockGenericRepo.createQueryBuilder.mockReturnValueOnce(builder);
    };

    it('persists the ordered images list instead of silently dropping it', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({ id: 'prod-1' });
      txSampleRoundRepoMock.count.mockResolvedValueOnce(0);
      mockSampleImageQuery([
        {
          id: 'image-0',
          sampleRoundId: 'round-1',
          orderIndex: 0,
          colorName: 'Red',
          storageKey: 'key-1',
          fileName: 'red.png',
          mimeType: 'image/png',
          uploadedAt: new Date(),
        },
        {
          id: 'image-1',
          sampleRoundId: 'round-1',
          orderIndex: 1,
          colorName: 'Blue',
          storageKey: 'key-2',
          fileName: 'blue.png',
          mimeType: 'image/png',
          uploadedAt: new Date(),
        },
      ]);

      const result = await service.createProductSampleRound(
        'po-1',
        'prod-1',
        {
          feedback: 'Fit ok',
          images: [
            { documentVersionId: 'ver-1', colorName: 'Red' },
            { documentVersionId: 'ver-2', colorName: 'Blue' },
          ],
        } as any,
        'user-1',
      );

      expect(txSampleImageRepoMock.save).toHaveBeenCalledWith([
        expect.objectContaining({
          documentVersionId: 'ver-1',
          colorNameSnapshot: 'Red',
          orderIndex: 0,
        }),
        expect.objectContaining({
          documentVersionId: 'ver-2',
          colorNameSnapshot: 'Blue',
          orderIndex: 1,
        }),
      ]);
      expect(result.images).toHaveLength(2);
    });

    it('skips image entries with no documentVersionId instead of inserting an invalid row', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({ id: 'prod-1' });
      txSampleRoundRepoMock.count.mockResolvedValueOnce(0);
      mockSampleImageQuery([]);

      const result = await service.createProductSampleRound(
        'po-1',
        'prod-1',
        { images: [{ colorName: 'Red' }] } as any,
        'user-1',
      );

      expect(txSampleImageRepoMock.save).not.toHaveBeenCalled();
      expect(result.images).toEqual([]);
    });

    it('creates a round with no images when none are provided', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({ id: 'prod-1' });
      txSampleRoundRepoMock.count.mockResolvedValueOnce(2);
      mockSampleImageQuery([]);

      const result = await service.createProductSampleRound(
        'po-1',
        'prod-1',
        { feedback: '2nd round' } as any,
        'user-1',
      );

      expect(result.roundNo).toBe(3);
      expect(result.images).toEqual([]);
    });

    it('rejects when the product is CLOSED', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        status: ProductStatus.CLOSED,
      });

      await expect(
        service.createProductSampleRound('po-1', 'prod-1', {} as any, 'user-1'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('Product sample round mutations — Khóa sản phẩm invariant', () => {
    const closedProduct = {
      id: 'prod-1',
      purchaseOrderId: 'po-1',
      status: ProductStatus.CLOSED,
    };

    const mockSampleImageQuery = (rows: any[]) => {
      const builder: any = {};
      [
        'innerJoin',
        'where',
        'andWhere',
        'select',
        'addSelect',
        'orderBy',
      ].forEach((method) => {
        builder[method] = jest.fn().mockReturnValue(builder);
      });
      builder.getRawMany = jest.fn().mockResolvedValue(rows);
      builder.getRawOne = jest.fn().mockResolvedValue(rows[0] ?? null);
      mockGenericRepo.createQueryBuilder.mockReturnValueOnce(builder);
    };

    it('updateProductSampleRound rejects when the product is CLOSED', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce(closedProduct);

      await expect(
        service.updateProductSampleRound(
          'po-1',
          'prod-1',
          'round-1',
          {} as any,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('presignProductSampleImage rejects when the product is CLOSED', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce(closedProduct);

      await expect(
        service.presignProductSampleImage('po-1', 'prod-1', 'round-1', {
          fileName: 'swatch.png',
          mimeType: 'image/png',
          sizeBytes: 100,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('confirmProductSampleImage rejects when the product is CLOSED', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce(closedProduct);

      await expect(
        service.confirmProductSampleImage(
          'po-1',
          'prod-1',
          'round-1',
          'user-1',
          {
            objectKey:
              'purchase-orders/po-1/products/prod-1/sample-rounds/round-1/images/x.png',
            fileName: 'swatch.png',
            mimeType: 'image/png',
            sizeBytes: 100,
          },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('removeProductSampleImage rejects when the product is CLOSED', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce(closedProduct);

      await expect(
        service.removeProductSampleImage(
          'po-1',
          'prod-1',
          'round-1',
          'image-1',
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('getProductSampleImageDownloadUrl still works when the product is CLOSED (read-only)', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce(closedProduct);
      mockGenericRepo.findOne.mockResolvedValueOnce({
        id: 'round-1',
        productId: 'prod-1',
      });
      mockSampleImageQuery([{ storageKey: 'key.png', fileName: 'swatch.png' }]);

      const result = await service.getProductSampleImageDownloadUrl(
        'po-1',
        'prod-1',
        'round-1',
        'image-1',
      );

      expect(result.url).toBe('https://s3.example/get');
    });
  });
  describe('audit trail', () => {
    it('writes nothing to the audit log when no actor is given', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        status: ProductStatus.DRAFT,
      });
      await service.saveProductOperationSteps('po-1', 'prod-1', {
        steps: [{ stepName: 'Cắt' }],
      } as any);
      expect(mockAuditService.recordEntityChange).not.toHaveBeenCalled();
    });

    it('records one event per save of the steps table, counting created/updated/deleted rows', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        status: ProductStatus.DRAFT,
        as3bCmBaseDays: 30,
      });
      mockExistingSteps = [
        {
          id: 'step-keep',
          stepName: 'May cổ',
          timePerPiece: '12.000',
          ssv: '0.000',
          targetTotal: 0,
          orderIndex: 0,
          isGroup: false,
          parentStepId: null,
        },
        { id: 'step-gone', stepName: 'Vắt sổ', orderIndex: 1 },
      ];

      await service.saveProductOperationSteps(
        'po-1',
        'prod-1',
        {
          steps: [
            { id: 'step-keep', stepName: 'May cổ', timePerPiece: 15 },
            { stepName: 'Đóng nút' },
          ],
          cmBaseDays: 30,
        } as any,
        ACTOR,
      );

      expect(auditCalls()).toHaveLength(1);
      const event = auditCalls()[0];
      expect(event).toEqual(
        expect.objectContaining({
          aggregateType: 'PurchaseOrderProductOperationStep',
          aggregateId: 'prod-1',
          parentId: 'prod-1',
          eventType: 'updated',
          reason: 'Tạo mới 1 công đoạn; Cập nhật 1 công đoạn; Xoá 1 công đoạn',
        }),
      );
      // "12.000" từ DB và 12 sau khi lưu không được tính là đổi.
      expect(event.changes).toContainEqual({
        fieldName: 'May cổ::timePerPiece',
        oldValue: 12,
        newValue: 15,
      });
      expect(
        event.changes.some((c: any) => c.fieldName === 'as3bCmBaseDays'),
      ).toBe(false);
    });

    it('records a PO status change with the action and the typed reason', async () => {
      const po = {
        id: 'po-1',
        poCode: 'PO-001',
        status: PoStatus.IN_PROGRESS,
      };
      mockPoRepo.findOne.mockResolvedValue(po);
      mockPoRepo.save.mockResolvedValue(po);

      await service.updateStatus(
        'po-1',
        { status: PoStatus.CANCELLED, reason: 'Khách huỷ đơn' },
        'user-1',
        ACTOR,
      );

      const event = auditCalls()[0];
      expect(event).toEqual(
        expect.objectContaining({
          aggregateType: 'PurchaseOrder',
          eventType: 'status_changed',
          reason: 'Hủy đơn hàng PO: Khách huỷ đơn',
        }),
      );
      expect(event.changes).toEqual(
        expect.arrayContaining([
          {
            fieldName: 'status',
            oldValue: 'in_progress',
            newValue: 'cancelled',
          },
          {
            fieldName: 'cancellationReason',
            oldValue: null,
            newValue: 'Khách huỷ đơn',
          },
        ]),
      );
    });

    it('records size changes per color, grouped by color name', async () => {
      mockProductRepo.findOne.mockResolvedValue({
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        productCode: 'P-1',
        productName: 'Áo',
        status: ProductStatus.DRAFT,
      });
      mockExistingColors = [
        { id: 'c-1', productId: 'prod-1', colorName: 'Đen', orderIndex: 0 },
        { id: 'c-2', productId: 'prod-1', colorName: 'Xanh', orderIndex: 1 },
      ];
      mockExistingColorSizes = [
        { productColorId: 'c-1', sizeLabel: 'M', quantity: 10 },
        { productColorId: 'c-2', sizeLabel: 'S', quantity: 5 },
      ];

      await service.updateProduct(
        'po-1',
        'prod-1',
        {
          colors: [
            {
              id: 'c-1',
              colorName: 'Đen',
              sizes: [{ sizeLabel: 'M', quantity: 20 }],
            },
          ],
        },
        'user-1',
        ACTOR,
      );

      expect(auditCalls()[0].changes).toEqual([
        { fieldName: 'Đen::sizes', oldValue: 'M: 10', newValue: 'M: 20' },
        { fieldName: 'Xanh::sizes', oldValue: 'S: 5', newValue: null },
      ]);
    });

    it('logs a removed sample image as "Xoá ảnh <file>", not as a deleted round', async () => {
      mockProductRepo.findOne.mockResolvedValue({
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        status: ProductStatus.DRAFT,
      });
      mockPoRepo.findOne.mockResolvedValue({
        id: 'po-1',
        status: PoStatus.IN_PROGRESS,
      });
      mockGenericRepo.findOne
        .mockResolvedValueOnce({
          id: 'round-1',
          productId: 'prod-1',
          roundNo: 2,
        })
        .mockResolvedValueOnce({
          id: 'img-1',
          sampleRoundId: 'round-1',
          documentVersionId: 'v-1',
        });
      mockDocVersionRepo.findOne.mockResolvedValueOnce({
        id: 'v-1',
        originalFileName: 'mau-2.jpg',
      });

      await service.removeProductSampleImage(
        'po-1',
        'prod-1',
        'round-1',
        'img-1',
        ACTOR,
      );

      expect(auditCalls()[0]).toEqual(
        expect.objectContaining({
          aggregateType: 'PurchaseOrderProductSampleRound',
          aggregateId: 'round-1',
          parentId: 'prod-1',
          targetLabel: 'Đợt may mẫu #2',
          eventType: 'deleted',
          reason: 'Xoá ảnh mau-2.jpg',
        }),
      );
    });
  });

  describe('getProductDetail / getProductColors / getProductDocuments (per-tab split)', () => {
    it('getProductDetail no longer returns colors/steps/sampleRounds/productionDocument/documents', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        productCode: 'SP-01',
        productName: 'Áo thun',
        sourceStyleId: null,
      });

      const result = await service.getProductDetail('po-1', 'prod-1');

      expect(result).not.toHaveProperty('colors');
      expect(result).not.toHaveProperty('operationSteps');
      expect(result).not.toHaveProperty('sampleRounds');
      expect(result).not.toHaveProperty('productionDocument');
      expect(result).not.toHaveProperty('documents');
      expect(result).not.toHaveProperty('totalQuantity');
      expect(result.productCode).toBe('SP-01');
    });

    it('getProductColors returns colors with per-color size totals', async () => {
      mockGenericRepo.find
        .mockResolvedValueOnce([
          { id: 'c-1', colorName: 'Đen', ratio: '1:2:1', orderIndex: 0 },
          { id: 'c-2', colorName: 'Trắng', ratio: null, orderIndex: 1 },
        ])
        .mockResolvedValueOnce([
          {
            id: 's-1',
            productColorId: 'c-1',
            sizeLabel: 'M',
            quantity: 20,
            orderIndex: 0,
          },
          {
            id: 's-2',
            productColorId: 'c-1',
            sizeLabel: 'L',
            quantity: 5,
            orderIndex: 1,
          },
          {
            id: 's-3',
            productColorId: 'c-2',
            sizeLabel: 'S',
            quantity: 3,
            orderIndex: 0,
          },
        ]);

      const result = await service.getProductColors('prod-1');

      expect(result.totalQuantity).toBe(28);
      expect(result.colors).toEqual([
        expect.objectContaining({
          colorName: 'Đen',
          ratio: '1:2:1',
          totalQuantity: 25,
        }),
        expect.objectContaining({
          colorName: 'Trắng',
          ratio: null,
          totalQuantity: 3,
        }),
      ]);
    });

    it('getProductColors returns an empty list without querying sizes when the product has no colors', async () => {
      mockGenericRepo.find.mockResolvedValueOnce([]);

      const result = await service.getProductColors('prod-1');

      expect(result).toEqual({ colors: [], totalQuantity: 0 });
    });

    it('getProductDocuments resolves a fresh presigned URL per document version', async () => {
      mockGenericRepo.find.mockResolvedValueOnce([
        {
          documentId: 'doc-1',
          productId: 'prod-1',
          purpose: 'tech_pack',
          linkedAt: new Date(),
        },
      ]);
      mockDocRepo.find.mockResolvedValueOnce([
        {
          id: 'doc-1',
          title: 'Techpack SP-01',
          documentCode: 'DOC-1',
          currentVersionId: 'v-1',
        },
      ]);
      mockDocVersionRepo.find.mockResolvedValueOnce([
        {
          id: 'v-1',
          documentId: 'doc-1',
          versionNo: 1,
          originalFileName: 'techpack.pdf',
          storageKey: 'purchase-orders/prod-1/techpack.pdf',
          byteSize: 1024,
          mimeType: 'application/pdf',
        },
      ]);

      const result = await service.getProductDocuments('prod-1');

      expect(result).toEqual([
        expect.objectContaining({
          documentId: 'doc-1',
          title: 'Techpack SP-01',
          fileUrl: 'https://s3.example/get',
          currentVersionNo: 1,
        }),
      ]);
      expect(storageMock.getPresignedGetUrl).toHaveBeenCalled();
    });

    it('getProductDocuments returns an empty list without touching Document/DocumentVersion when nothing is linked', async () => {
      mockGenericRepo.find.mockResolvedValueOnce([]);

      const result = await service.getProductDocuments('prod-1');

      expect(result).toEqual([]);
      expect(mockDocRepo.find).not.toHaveBeenCalled();
    });

    it('getProductDocuments filters by purpose at the DB level, not just in the response, so the Bảng màu tab does not pay to presign every other document', async () => {
      mockGenericRepo.find.mockResolvedValueOnce([]);

      await service.getProductDocuments('prod-1', 'color_card');

      expect(mockGenericRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { productId: 'prod-1', purpose: 'color_card' },
        }),
      );
    });

    it('getProductDocuments rejects an unknown purpose value with a 400 instead of forwarding it to the DB', async () => {
      await expect(
        service.getProductDocuments('prod-1', '__proto__'),
      ).rejects.toThrow(BadRequestException);
      expect(mockGenericRepo.find).not.toHaveBeenCalled();
    });
  });

  describe('PO đã khóa/hủy — dữ liệu sản phẩm bên trong cũng bị đóng băng', () => {
    const openProduct = {
      id: 'prod-1',
      purchaseOrderId: 'po-1',
      productCode: 'P-1',
      productName: 'Áo',
      status: ProductStatus.DRAFT,
    };

    const productWrites: Array<[string, () => Promise<unknown>]> = [
      [
        'updateProduct',
        () =>
          service.updateProduct(
            'po-1',
            'prod-1',
            { productName: 'X' } as any,
            'user-1',
          ),
      ],
      ['removeProduct', () => service.removeProduct('po-1', 'prod-1')],
      [
        'updateProductStatus',
        () =>
          service.updateProductStatus('po-1', 'prod-1', ProductStatus.DRAFT),
      ],
      [
        'saveProductOperationSteps',
        () =>
          service.saveProductOperationSteps('po-1', 'prod-1', {
            steps: [],
          } as any),
      ],
      [
        'createProductSampleRound',
        () => service.createProductSampleRound('po-1', 'prod-1', {} as any),
      ],
      [
        'updateProductProductionDoc',
        () =>
          service.updateProductProductionDoc('po-1', 'prod-1', {
            section3Notes: 'x',
          }),
      ],
      [
        'linkProductDocument',
        () => service.linkProductDocument('po-1', 'prod-1', 'doc-1'),
      ],
      [
        'updateProductDocumentPurpose',
        () =>
          service.updateProductDocumentPurpose(
            'po-1',
            'prod-1',
            'doc-1',
            DocumentPurpose.TECH_PACK,
          ),
      ],
      [
        'unlinkProductDocument',
        () => service.unlinkProductDocument('po-1', 'prod-1', 'doc-1'),
      ],
      [
        'presignProductDocument',
        () =>
          service.presignProductDocument('po-1', 'prod-1', {
            fileName: 'a.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 10,
            purpose: DocumentPurpose.TECH_PACK,
          } as any),
      ],
    ];

    it.each([
      [PoStatus.CANCELLED, 'Đơn hàng PO đã hủy'],
      [PoStatus.CLOSED, 'Đơn hàng PO đã khóa'],
    ])('PO %s: mọi thao tác ghi cấp sản phẩm bị chặn', async (status, msg) => {
      mockProductRepo.findOne.mockResolvedValue(openProduct);
      mockPoRepo.findOne.mockResolvedValue({ id: 'po-1', status });

      for (const [name, call] of productWrites) {
        await expect(call()).rejects.toThrow(msg);
        expect({
          name,
          tx: mockDataSource.transaction.mock.calls.length,
        }).toEqual({
          name,
          tx: 0,
        });
      }
      expect(storageMock.getPresignedPutUrl).not.toHaveBeenCalled();
    });

    it('từ chối sản phẩm không thuộc PO trên URL (không đi vòng qua PO đang mở)', async () => {
      mockProductRepo.findOne.mockResolvedValue(null);

      await expect(
        service.saveProductOperationSteps('po-1', 'prod-of-other-po', {
          steps: [],
        } as any),
      ).rejects.toThrow(NotFoundException);
      expect(mockProductRepo.findOne).toHaveBeenCalledWith({
        where: { id: 'prod-of-other-po', purchaseOrderId: 'po-1' },
      });
    });

    it('tài liệu sản xuất của sản phẩm đã khóa không sửa được', async () => {
      mockProductRepo.findOne.mockResolvedValue({
        ...openProduct,
        status: ProductStatus.CLOSED,
      });

      await expect(
        service.updateProductProductionDoc('po-1', 'prod-1', {
          section3Notes: 'x',
        }),
      ).rejects.toThrow('Sản phẩm đã bị khóa');
      expect(mockDataSource.transaction).not.toHaveBeenCalled();
    });
  });

  describe('Tài liệu sản xuất PO — ảnh lưu object key, đọc thì ký lại', () => {
    const signed = (key: string) =>
      `https://bucket.s3.amazonaws.com/${key}?X-Amz-Credential=AKIA&X-Amz-Signature=abc`;

    it('rút link S3 đã ký về object key trước khi lưu DB', async () => {
      mockProductRepo.findOne.mockResolvedValue({
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        productCode: 'P-1',
        status: ProductStatus.DRAFT,
      });
      mockGenericRepo.findOne.mockResolvedValueOnce({
        id: 'doc-1',
        productId: 'prod-1',
        name: 'Doc',
      });

      await service.updateProductProductionDoc('po-1', 'prod-1', {
        section1ImageUrl: signed('purchase-orders/prod-1/s1.png'),
        sizeData: [{ imageUrl: signed('purchase-orders/prod-1/size.png') }],
        sections: [
          {
            title: 'Mục 6',
            imageGroups: [
              { imageUrls: [signed('purchase-orders/prod-1/sec.png')] },
            ],
          },
        ],
      });

      const saved = mockGenericRepo.save.mock.calls.map((c) => c[0]);
      const savedDoc = saved.find((d) => d && d.id === 'doc-1');
      expect(savedDoc.section1ImageUrl).toBe('purchase-orders/prod-1/s1.png');
      expect(savedDoc.sizeData).toEqual([
        { imageUrl: 'purchase-orders/prod-1/size.png' },
      ]);
      const savedSections = saved.find((d) => Array.isArray(d)) as any[];
      expect(savedSections[0].imageGroups).toEqual([
        { imageUrls: ['purchase-orders/prod-1/sec.png'] },
      ]);
      expect(JSON.stringify(saved)).not.toContain('X-Amz-Signature');
    });

    it('ký lại URL cho mọi ảnh khi đọc và không trả cột nội bộ', async () => {
      mockGenericRepo.findOne.mockResolvedValueOnce({
        id: 'doc-1',
        productId: 'prod-1',
        name: 'Doc',
        rowVersion: '3',
        createdBy: 'user-1',
        section1ImageUrl: 'purchase-orders/prod-1/s1.png',
        sizeData: [{ imageUrl: 'purchase-orders/prod-1/size.png' }],
      });
      mockGenericRepo.find
        .mockResolvedValueOnce([
          {
            id: 'sec-1',
            productionDocumentId: 'doc-1',
            sectionCode: 'SEC_DYN_5',
            title: 'Mục 6',
            content: null,
            imageGroups: [{ imageUrls: ['purchase-orders/prod-1/sec.png'] }],
            orderIndex: 5,
            isFixed: false,
          },
        ])
        .mockResolvedValueOnce([
          {
            id: 'row-1',
            productionDocumentId: 'doc-1',
            sizeLabel: 'M',
            measurementName: 'Dài áo',
            measurementValue: '70',
            tolerance: null,
            orderIndex: 1,
          },
        ]);

      const doc = await service.getProductProductionDoc('prod-1');

      expect(doc?.section1ImageUrl).toBe('https://s3.example/get');
      expect(doc?.sizeData).toEqual([{ imageUrl: 'https://s3.example/get' }]);
      expect(doc?.sections[0].imageGroups[0].imageUrls).toEqual([
        'https://s3.example/get',
      ]);
      expect(doc).not.toHaveProperty('rowVersion');
      expect(doc).not.toHaveProperty('createdBy');
      expect(doc?.sections[0]).not.toHaveProperty('productionDocumentId');
      expect(doc?.sizeRows[0]).not.toHaveProperty('productionDocumentId');
    });
  });
  describe('Xoá sản phẩm/PO đã có BOM và chống bấm đúp khi tạo đợt may mẫu', () => {
    const txWithBom = (products: any[]) => {
      const manager = {
        findOne: jest
          .fn()
          .mockImplementation((entity: any) =>
            Promise.resolve(
              entity === Bom
                ? { id: 'bom-1', purchaseOrderProductId: 'prod-1' }
                : null,
            ),
          ),
        find: jest.fn().mockResolvedValue(products),
        delete: jest.fn(),
      };
      mockDataSource.transaction.mockImplementationOnce((cb: any) =>
        cb(manager),
      );
      return manager;
    };

    it('chặn xoá sản phẩm đã có BOM với thông báo rõ ràng, không xoá gì', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        productCode: 'P-1',
        status: ProductStatus.DRAFT,
      });
      const manager = txWithBom([]);

      await expect(service.removeProduct('po-1', 'prod-1')).rejects.toThrow(
        new ConflictException('Sản phẩm đã có NPL, không thể xóa.'),
      );
      expect(manager.delete).not.toHaveBeenCalled();
    });

    it('chặn xoá PO nháp khi có sản phẩm đã có BOM, nêu rõ mã sản phẩm', async () => {
      mockPoRepo.findOne.mockResolvedValueOnce({
        id: 'po-1',
        poCode: 'PO-1',
        status: PoStatus.DRAFT,
      });
      const manager = txWithBom([
        { id: 'prod-0', productCode: 'P-0' },
        { id: 'prod-1', productCode: 'P-1' },
      ]);

      await expect(service.remove('po-1')).rejects.toThrow(
        'Sản phẩm P-1 đã có NPL, không thể xóa đơn hàng PO.',
      );
      expect(manager.delete).not.toHaveBeenCalled();
    });

    it('khoá dòng sản phẩm khi đánh số đợt may mẫu, để 2 request cùng lúc không trùng số', async () => {
      mockProductRepo.findOne.mockResolvedValueOnce({
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        status: ProductStatus.DRAFT,
      });
      txSampleRoundRepoMock.count.mockResolvedValueOnce(2);
      const manager = {
        findOne: jest.fn().mockResolvedValue(null),
        getRepository: jest
          .fn()
          .mockImplementation((entity: any) =>
            entity === PurchaseOrderProductSampleRound
              ? txSampleRoundRepoMock
              : entity === PurchaseOrderProductSampleImage
                ? txSampleImageRepoMock
                : mockGenericRepo,
          ),
      };
      mockDataSource.transaction.mockImplementationOnce((cb: any) =>
        cb(manager),
      );
      const builder: any = {};
      [
        'innerJoin',
        'where',
        'andWhere',
        'select',
        'addSelect',
        'orderBy',
      ].forEach((m) => (builder[m] = jest.fn().mockReturnValue(builder)));
      builder.getRawMany = jest.fn().mockResolvedValue([]);
      mockGenericRepo.createQueryBuilder.mockReturnValueOnce(builder);

      await service.createProductSampleRound('po-1', 'prod-1', {} as any);

      expect(manager.findOne).toHaveBeenCalledWith(PurchaseOrderProduct, {
        where: { id: 'prod-1' },
        lock: { mode: 'pessimistic_write' },
      });
      expect(txSampleRoundRepoMock.create).toHaveBeenCalledWith(
        expect.objectContaining({ roundNo: 3 }),
      );
    });
  });
  describe('Ảnh sản phẩm PO chỉ được trỏ tới object thuộc PO hoặc Mẫu Fit nguồn', () => {
    const product = {
      id: 'prod-1',
      purchaseOrderId: 'po-1',
      productCode: 'P-1',
      productName: 'Áo',
      status: ProductStatus.DRAFT,
      sourceStyleId: 'style-1',
    };

    it.each([
      ['purchase-orders/po-1/documents/sample_image/a.png'],
      ['styles/style-1/documents/sample_image/base.png'],
    ])('chấp nhận %s', async (key) => {
      mockProductRepo.findOne.mockResolvedValueOnce({ ...product });
      await expect(
        service.updateProduct('po-1', 'prod-1', {
          structureImageVersionId: key,
        } as any),
      ).resolves.toBeDefined();
    });

    it.each([
      ['purchase-orders/po-OTHER/documents/sample_image/a.png'],
      ['styles/style-OTHER/documents/x.png'],
      ['users/u-1/avatar.png'],
    ])('từ chối key ngoài phạm vi: %s', async (key) => {
      mockProductRepo.findOne.mockResolvedValueOnce({ ...product });
      await expect(
        service.updateProduct('po-1', 'prod-1', {
          structureImageVersionId: key,
        } as any),
      ).rejects.toThrow('Ảnh sản phẩm không hợp lệ.');
    });
  });
});
