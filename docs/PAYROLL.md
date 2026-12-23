# Fixed salary payroll (Module 8, replaced)

Written for: the people who run payroll at ACEVA Technology (Private) Limited, and the developers who maintain it.

## The rule

```
net salary = fixed monthly salary - advance salary - income tax - other deductions
```

Only the **fixed monthly salary** is required. Advance salary, income tax and other deductions are optional (empty means zero).
There is no overtime, bonus, commission, allowance, attendance deduction or automatic tax. Amounts are exact decimals in PKR,
rounded to the paisa. A net salary below zero is refused.

## Who does what

| Person | Can |
|---|---|
| Director | Sets fixed salaries in People or in Payroll (`people.manage_pay`; never their own, confirm again). Reads payroll, payslips and reports |
| Finance duty (`payroll.prepare`) | Sets fixed salaries in Payroll (never their own, confirm again, with a reason; only the salary, not bank details or allowances). Opens a month, enters the optional deductions, locks the month, marks salaries paid, takes a payment back, opens a locked month again |
| Director, Owner, Finance (`payroll.view`) | Read the months, the salary list, the report and everyone's payslip PDF (every read is audited) |
| Every employee (`payroll.view_own`) | See and download their own payslips of locked months |

The Director holds `payroll.view` and `people.manage_pay` but not `payroll.prepare`: to run payroll the Director also takes the Finance duty.

## The month

1. **Salary details** tab: everyone's fixed salary. The Finance duty and the Director set it here with **Set salary** or **Edit** (not their own).
2. **Monthly payroll** tab: pick a month and press *Open month*. One line is made for everyone who worked at some point in that month and has a fixed salary above zero.
3. Fill in the optional advance, income tax and other deductions (and a note) per employee. *Refresh* adds people who were missing and brings fixed salaries up to date; deductions are kept.
4. *Lock month*: the lines are frozen (the database refuses any change), every employee gets a "payslip ready" notification, and a leaver's final settlement is marked settled.
5. Mark salaries paid, one by one or all at once, with the date, method (bank transfer, cash, cheque, other) and a reference. A payment can be taken back with a reason. When every salary is paid the month is **Paid**.
6. A locked month can be opened again with a reason, until any salary in it is marked paid.
7. **Reports** tab: the monthly report as a PDF or a CSV; each employee's payslip as a PDF.

Month status: *Not opened*, *Open*, *Locked*, *Paid*. The home page card shows only that status and the head count, never an amount or a name.

## What it does not do

- It posts nothing to the ledger. Finance records the salary entry by hand in the ledger, as every other entry. The month close item "Payroll posted or locked" is done when a payroll month is locked or a salary entry is posted.
- Attendance never changes a salary: unpaid leave or lateness does not change pay by itself, and Finance enters any deduction under "other deductions". Each line only shows the month's attendance hours (regular, additional and automatic check-outs) for information, copied when the month is opened, refreshed or locked (docs/ATTENDANCE-SESSIONS.md section 9). Those hours are never paid or deducted.
- It does not hold allowances. The People form may still store them; payroll ignores them.
- Sales commission lines are not paid through payroll.

## Data

The tables of the earlier payroll are reused: `payroll_runs` (one row per month, `stage` draft = open, approved = locked), `payroll_lines` (new column `note`; the amount columns hold the fixed salary and the three deductions; the bonus, allowance and unpaid-leave columns are zero), and the new table `payroll_payments` (one row per paid salary: date, method, reference, who recorded it). Whether a month is *Paid* is derived from the payment rows.
Nothing of the earlier payroll was deleted (tax slab sets, advances, adjustments, payslips stay in the database; no screen shows them). The migration `20261223090000_fixed_salary_payroll` also moves any run that was waiting for approval back to open, and lets the database open a locked month again while it has no payments and no ledger entry from the earlier payroll.

## Payslips and reports

Made on demand as PDF files by the server (a small built-in writer, no library): company name, blue header, employee block, fixed salary, the deductions that are above zero, net salary, paid status. The report has a summary (employees, fixed salaries, deductions, net payable, paid, still to pay) and one row per employee over as many pages as needed; the PDF fonts cover Latin letters only, so a letter outside them (for example Urdu script) is printed as "?" in the PDF (the CSV keeps every letter); the CSV is safe to open in a spreadsheet (a name starting with `=` or `+` cannot run as a formula).

## Audit

`payroll.month.created`, `.refreshed`, `.locked`, `.reopened`, `.paid_all`; `payroll.line.updated`, `.removed`, `.paid`, `.unpaid`; `payroll.report.exported`; `payroll.payslip.downloaded`; `payroll.salaries.viewed`; `payroll.run.viewed`; a salary change is `employee.pay.updated`. None of them holds an amount.

## API and tests

Routes: [API.md](API.md), section "M8: payroll (fixed salary)". Tests: `backend/src/payroll/*.test.ts` (rule, documents), `backend/test/payroll-fixed.test.ts` (the whole month through HTTP and the real database), `backend/test/m7-m9-e2e.test.ts` (attendance to month close), `frontend/src/features/payroll/logic.test.ts`.
