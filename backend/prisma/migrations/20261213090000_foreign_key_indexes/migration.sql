-- Indexes for foreign keys that code looks rows up by (the database does not create one for a foreign key on its own).
-- Without them a lookup such as "all replies to this message" or "all payslips of this run" reads the whole table, and
-- deleting a parent row (an outbox event, for example) reads the whole child table to check nothing still points at it.
-- Only columns that something filters or joins on are listed. Pure "who did it" columns (approved_by, set_by, actor,
-- created_by, ...) are left out: nothing reads rows by them, and employees are never deleted.

CREATE INDEX "attendance_corrections_record_id_idx" ON "attendance_corrections"("record_id");
CREATE INDEX "integration_email_checks_lead_id_idx" ON "integration_email_checks"("lead_id");
CREATE INDEX "integration_items_activity_id_idx" ON "integration_items"("activity_id");
CREATE INDEX "integration_items_duplicate_of_id_idx" ON "integration_items"("duplicate_of_id");
CREATE INDEX "integration_items_lead_id_idx" ON "integration_items"("lead_id");
CREATE INDEX "journal_entries_project_id_idx" ON "journal_entries"("project_id");
CREATE INDEX "leave_entitlements_leave_type_id_idx" ON "leave_entitlements"("leave_type_id");
CREATE INDEX "leave_requests_leave_type_id_idx" ON "leave_requests"("leave_type_id");
CREATE INDEX "ledger_accounts_parent_id_idx" ON "ledger_accounts"("parent_id");
CREATE INDEX "messages_parent_id_idx" ON "messages"("parent_id");
CREATE INDEX "outbox_consumptions_event_id_idx" ON "outbox_consumptions"("event_id");
CREATE INDEX "payment_allocations_payment_id_idx" ON "payment_allocations"("payment_id");
CREATE INDEX "payslips_run_id_idx" ON "payslips"("run_id");
CREATE INDEX "recurring_billing_rules_party_id_idx" ON "recurring_billing_rules"("party_id");
CREATE INDEX "sales_commission_lines_rule_id_idx" ON "sales_commission_lines"("rule_id");
CREATE INDEX "sales_companies_party_id_idx" ON "sales_companies"("party_id");
CREATE INDEX "sales_daily_reports_log_id_idx" ON "sales_daily_reports"("log_id");
CREATE INDEX "sales_leads_import_batch_id_idx" ON "sales_leads"("import_batch_id");
CREATE INDEX "sales_proof_requests_log_id_idx" ON "sales_proof_requests"("log_id");
CREATE INDEX "saved_messages_message_id_idx" ON "saved_messages"("message_id");
CREATE INDEX "score_weight_versions_department_id_idx" ON "score_weight_versions"("department_id");
CREATE INDEX "scorecards_weights_version_id_idx" ON "scorecards"("weights_version_id");
CREATE INDEX "task_repeat_rules_project_id_idx" ON "task_repeat_rules"("project_id");
CREATE INDEX "same_level_reporting_rules_employee_role_id_idx" ON "same_level_reporting_rules"("employee_role_id");
CREATE INDEX "message_reactions_employee_id_idx" ON "message_reactions"("employee_id");
CREATE INDEX "payroll_adjustments_employee_id_idx" ON "payroll_adjustments"("employee_id");
CREATE INDEX "payroll_items_employee_id_idx" ON "payroll_items"("employee_id");
CREATE INDEX "sales_deals_won_requested_by_id_idx" ON "sales_deals"("won_requested_by_id");
CREATE INDEX "sales_deals_won_confirmed_by_id_idx" ON "sales_deals"("won_confirmed_by_id");
CREATE INDEX "hire_requests_decided_by_idx" ON "hire_requests"("decided_by");
CREATE INDEX "integration_count_flags_resolved_by_idx" ON "integration_count_flags"("resolved_by");
CREATE INDEX "sales_proof_requests_closed_by_id_idx" ON "sales_proof_requests"("closed_by_id");
CREATE INDEX "sales_reassignment_issues_resolved_to_id_idx" ON "sales_reassignment_issues"("resolved_to_id");
