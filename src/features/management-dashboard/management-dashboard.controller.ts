import { Controller, Get, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { Auth } from '../../common/decorators/auth.decorator';
import { RequestUser } from '../auth/jwt-payload.type';
import { DashboardSummaryQueryDto } from './dto/dashboard-summary-query.dto';
import { ManagementDashboardSummaryDto } from './dto/management-dashboard-summary.dto';
import { ManagementDashboardService } from './management-dashboard.service';
import { ManagementPurchaseOrdersQueryDto } from './dto/management-purchase-orders-query.dto';
import { ManagementPurchaseOrdersOverviewDto } from './dto/management-purchase-orders-overview.dto';

const MANAGEMENT_ACCESS_PERMISSION = 'management.area.access';

@ApiTags('Management Dashboard')
@ApiBearerAuth()
@Auth(MANAGEMENT_ACCESS_PERMISSION)
@Controller('management/dashboard')
export class ManagementDashboardController {
  constructor(
    private readonly managementDashboardService: ManagementDashboardService,
  ) {}

  @Get('summary')
  @ApiOkResponse({ type: ManagementDashboardSummaryDto })
  getSummary(
    @Query() query: DashboardSummaryQueryDto,
    @Req() req: Request & { user: RequestUser },
  ): Promise<ManagementDashboardSummaryDto> {
    return this.managementDashboardService.getSummary(query, req.user);
  }

  @Get('purchase-orders')
  @ApiOkResponse({ type: ManagementPurchaseOrdersOverviewDto })
  getPurchaseOrdersOverview(
    @Query() query: ManagementPurchaseOrdersQueryDto,
  ): Promise<ManagementPurchaseOrdersOverviewDto> {
    return this.managementDashboardService.getPurchaseOrdersOverview(query);
  }
}
