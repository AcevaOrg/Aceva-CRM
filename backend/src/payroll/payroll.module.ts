import { Module } from '@nestjs/common';
import { OrgModule } from '../org/org.module';
import { PeopleModule } from '../people/people.module';
import { FinalSettlementService } from './final-settlement.service';
import { PayrollController } from './payroll.controller';
import { PayrollDocumentsService } from './payroll-documents.service';
import { PayrollMonthsService } from './payroll-months.service';

/**
 * Fixed salary payroll (replaces the approval-chain payroll of Module 8). One payroll per month: fixed salary minus the
 * optional advance, income tax and other deductions; payment tracking; PDF payslips and monthly reports.
 * Nothing is posted to the ledger: Finance makes any salary entry by hand. Final settlements stay (the consumer of the
 * Module 3 leaver event); a leaver's last month is marked settled when it is locked.
 */
@Module({
  imports: [OrgModule, PeopleModule],
  controllers: [PayrollController],
  providers: [PayrollMonthsService, PayrollDocumentsService, FinalSettlementService],
  exports: [PayrollMonthsService],
})
export class PayrollModule {}
