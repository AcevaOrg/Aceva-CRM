import type { PrismaClient } from '../src/generated/prisma/client';

/** Test support for the fixed salary payroll: the API prefix and a helper that sets a person's fixed monthly salary. */
export const API = '/api/v1';

/** Gives a person a fixed monthly salary directly in the database (the Director's People screen is tested elsewhere). */
export async function setSalary(prisma: PrismaClient, empId: string, base: string): Promise<string> {
  const person = await prisma.employee.findUniqueOrThrow({ where: { empId }, select: { id: true } });
  const data = { baseSalary: base, allowances: '0' };
  await prisma.employeePay.upsert({ where: { employeeId: person.id }, update: data, create: { employeeId: person.id, ...data } });
  return person.id;
}
