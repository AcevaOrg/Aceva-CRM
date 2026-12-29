import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import {
  createPayrollMonthSchema,
  monthSchema,
  payPayrollSchema,
  payrollReportQuerySchema,
  reopenPayrollMonthSchema,
  setFixedSalarySchema,
  unpayPayrollLineSchema,
  updatePayrollLineSchema,
} from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { ClientInfo, CurrentActor, CurrentSessionId, FinanceScreen, RequestInfo, RequirePermission } from '../access/decorators';
import { createZodDto } from '../common/zod-validation.pipe';
import { PeopleService } from '../people/people.service';
import { PayrollDocumentsService, type PayrollFile } from './payroll-documents.service';
import { PayrollMonthsService } from './payroll-months.service';

class CreateMonthDto extends createZodDto(createPayrollMonthSchema) {}
class UpdateLineDto extends createZodDto(updatePayrollLineSchema) {}
class ReopenDto extends createZodDto(reopenPayrollMonthSchema) {}
class PayDto extends createZodDto(payPayrollSchema) {}
class SetSalaryDto extends createZodDto(setFixedSalarySchema) {}
class UnpayDto extends createZodDto(unpayPayrollLineSchema) {}
class MonthParamDto extends createZodDto(z.object({ month: monthSchema })) {}
class ReportQueryDto extends createZodDto(payrollReportQuerySchema) {}

function send(res: Response, file: PayrollFile): StreamableFile | string {
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
  res.setHeader('Cache-Control', 'no-store');
  return typeof file.body === 'string' ? file.body : new StreamableFile(file.body);
}

/**
 * Fixed salary payroll. Highly confidential: every management route is a finance screen (10-minute idle limit; a refused
 * permission answers 404). One payroll per month: open (editable), locked (frozen, salaries can be marked paid), paid.
 * Reading, the PDF payslips and the report need payroll.view (Finance, Director, Owner); changing anything needs payroll.prepare
 * (the Finance duty). The Finance duty sets fixed salaries here (never its own); the Director sets them in People.
 */
@ApiTags('payroll')
@Controller('payroll')
export class PayrollController {
  constructor(
    private readonly months: PayrollMonthsService,
    private readonly documents: PayrollDocumentsService,
    private readonly people: PeopleService,
  ) {}

  @Get('months')
  @FinanceScreen()
  @RequirePermission('payroll.view')
  @ApiOperation({ summary: 'Every month that has a payroll, newest first, with its status and totals' })
  list() {
    return this.months.list();
  }

  @Get('salaries')
  @FinanceScreen()
  @RequirePermission('payroll.view')
  @ApiOperation({ summary: "Everyone's fixed monthly salary (audited sensitive view)" })
  salaries(@CurrentActor() actor: Actor, @ClientInfo() client: RequestInfo) {
    return this.months.salaries(actor, client);
  }

  @Put('salaries/:empId')
  @FinanceScreen()
  @RequirePermission('payroll.prepare')
  @ApiOperation({ summary: "Set one employee's fixed monthly salary (never your own; password confirmed again; reason logged)" })
  setSalary(@CurrentActor() actor: Actor, @CurrentSessionId() sessionId: string | null, @Param('empId') empId: string, @Body() body: SetSalaryDto, @ClientInfo() client: RequestInfo) {
    return this.people.setFixedSalary(actor, empId, body, client, sessionId);
  }

  @Get('me')
  @RequirePermission('payroll.view_own')
  @ApiOperation({ summary: 'My payslips (locked months only), newest first' })
  mine(@CurrentActor() actor: Actor) {
    return this.months.mine(actor);
  }

  @Get('me/:month/payslip')
  @RequirePermission('payroll.view_own')
  @ApiOperation({ summary: 'My payslip for a month as a PDF (404 until the month is locked)' })
  async myPayslip(@CurrentActor() actor: Actor, @Param() params: MonthParamDto, @ClientInfo() client: RequestInfo, @Res({ passthrough: true }) res: Response) {
    return send(res, await this.documents.myPayslip(actor, params.month, client));
  }

  @Get('months/:month')
  @FinanceScreen()
  @RequirePermission('payroll.view')
  @ApiOperation({ summary: 'One month with every employee line (audited sensitive view). A month without a payroll answers status "none"' })
  detail(@CurrentActor() actor: Actor, @Param() params: MonthParamDto, @ClientInfo() client: RequestInfo) {
    return this.months.detail(actor, params.month, client);
  }

  @Post('months')
  @FinanceScreen()
  @RequirePermission('payroll.prepare')
  @ApiOperation({ summary: 'Open the payroll of a month: one line per employee who has a fixed salary' })
  create(@CurrentActor() actor: Actor, @Body() body: CreateMonthDto, @ClientInfo() client: RequestInfo) {
    return this.months.create(actor, body, client);
  }

  @Post('months/:month/refresh')
  @HttpCode(200)
  @FinanceScreen()
  @RequirePermission('payroll.prepare')
  @ApiOperation({ summary: 'Open month: add employees who are missing and bring fixed salaries up to what People holds today' })
  refresh(@CurrentActor() actor: Actor, @Param() params: MonthParamDto, @ClientInfo() client: RequestInfo) {
    return this.months.refresh(actor, params.month, client);
  }

  @Post('months/:month/lock')
  @HttpCode(200)
  @FinanceScreen()
  @RequirePermission('payroll.prepare')
  @ApiOperation({ summary: 'Lock the month: the lines are frozen and salaries can be marked paid' })
  lock(@CurrentActor() actor: Actor, @Param() params: MonthParamDto, @ClientInfo() client: RequestInfo) {
    return this.months.lock(actor, params.month, client);
  }

  @Post('months/:month/reopen')
  @HttpCode(200)
  @FinanceScreen()
  @RequirePermission('payroll.prepare')
  @ApiOperation({ summary: 'Open a locked month again (reason kept). Refused while any salary in it is marked paid' })
  reopen(@CurrentActor() actor: Actor, @Param() params: MonthParamDto, @Body() body: ReopenDto, @ClientInfo() client: RequestInfo) {
    return this.months.reopen(actor, params.month, body.reason, client);
  }

  @Patch('months/:month/lines/:lineId')
  @FinanceScreen()
  @RequirePermission('payroll.prepare')
  @ApiOperation({ summary: 'Set the optional advance salary, income tax and other deductions (and a note) of one employee. Open month only' })
  updateLine(
    @CurrentActor() actor: Actor,
    @Param() params: MonthParamDto,
    @Param('lineId', ParseUUIDPipe) lineId: string,
    @Body() body: UpdateLineDto,
    @ClientInfo() client: RequestInfo,
  ) {
    return this.months.updateLine(actor, params.month, lineId, body, client);
  }

  @Delete('months/:month/lines/:lineId')
  @FinanceScreen()
  @RequirePermission('payroll.prepare')
  @ApiOperation({ summary: 'Take an employee out of an open month' })
  removeLine(@CurrentActor() actor: Actor, @Param() params: MonthParamDto, @Param('lineId', ParseUUIDPipe) lineId: string, @ClientInfo() client: RequestInfo) {
    return this.months.removeLine(actor, params.month, lineId, client);
  }

  @Post('months/:month/lines/:lineId/pay')
  @HttpCode(200)
  @FinanceScreen()
  @RequirePermission('payroll.prepare')
  @ApiOperation({ summary: 'Mark one salary paid (date, method, reference). Locked month only' })
  pay(@CurrentActor() actor: Actor, @Param() params: MonthParamDto, @Param('lineId', ParseUUIDPipe) lineId: string, @Body() body: PayDto, @ClientInfo() client: RequestInfo) {
    return this.months.pay(actor, params.month, lineId, body, client);
  }

  @Post('months/:month/lines/:lineId/unpay')
  @HttpCode(200)
  @FinanceScreen()
  @RequirePermission('payroll.prepare')
  @ApiOperation({ summary: 'Take a payment record back (marked paid by mistake). Reason kept' })
  unpay(@CurrentActor() actor: Actor, @Param() params: MonthParamDto, @Param('lineId', ParseUUIDPipe) lineId: string, @Body() body: UnpayDto, @ClientInfo() client: RequestInfo) {
    return this.months.unpay(actor, params.month, lineId, body.reason, client);
  }

  @Post('months/:month/pay-all')
  @HttpCode(200)
  @FinanceScreen()
  @RequirePermission('payroll.prepare')
  @ApiOperation({ summary: 'Mark every salary of a locked month that is not paid yet' })
  payAll(@CurrentActor() actor: Actor, @Param() params: MonthParamDto, @Body() body: PayDto, @ClientInfo() client: RequestInfo) {
    return this.months.payAll(actor, params.month, body, client);
  }

  @Get('months/:month/report')
  @FinanceScreen()
  @RequirePermission('payroll.view')
  @ApiOperation({ summary: 'The monthly payroll report as a PDF (default) or CSV (logged)' })
  async report(@CurrentActor() actor: Actor, @Param() params: MonthParamDto, @Query() query: ReportQueryDto, @ClientInfo() client: RequestInfo, @Res({ passthrough: true }) res: Response) {
    return send(res, await this.documents.report(actor, params.month, query.format, client));
  }

  @Get('months/:month/lines/:lineId/payslip')
  @FinanceScreen()
  @RequirePermission('payroll.view')
  @ApiOperation({ summary: "One employee's payslip as a PDF (logged). Before the month is locked it is marked as a draft" })
  async payslip(
    @CurrentActor() actor: Actor,
    @Param() params: MonthParamDto,
    @Param('lineId', ParseUUIDPipe) lineId: string,
    @ClientInfo() client: RequestInfo,
    @Res({ passthrough: true }) res: Response,
  ) {
    return send(res, await this.documents.payslip(actor, params.month, lineId, client));
  }
}
