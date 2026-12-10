import { NextRequest } from 'next/server';
import { Prisma } from '@prisma/client';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { apiSuccess, apiError } from '@/lib/api-response';
import { CreateBudgetSchema } from '@/lib/validations/budget';
import { normalizeCategoryKey } from '@/lib/categories';
import { z } from 'zod';

const CreateBudgetRangeSchema = CreateBudgetSchema.extend({
  durationMonths: z.number().int().min(2).max(60),
});

export async function POST(request: NextRequest) {
  const session = await getCurrentUser();
  if (!session) return apiError('UNAUTHORIZED', 'Silakan masuk terlebih dahulu', 401);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError('VALIDATION_ERROR', 'Format request tidak valid', 400);
  }
  const parsed = CreateBudgetRangeSchema.safeParse(body);
  if (!parsed.success) return apiError('VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Data anggaran tidak valid', 400);

  const { category, limitAmount, month, year, durationMonths } = parsed.data;
  const canonicalCategory = normalizeCategoryKey(category);
  const periods = Array.from({ length: durationMonths }, (_, index) => {
    const date = new Date(year, month - 1 + index, 1);
    return { month: date.getMonth() + 1, year: date.getFullYear() };
  });
  if (periods.some((period) => period.year > 2100)) {
    return apiError('VALIDATION_ERROR', 'Periode akhir maksimal tahun 2100', 400);
  }

  try {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.budget.findMany({
        where: { userId: session.userId, category: canonicalCategory, OR: periods },
        select: { id: true },
      });
      if (existing.length) throw new Error('DUPLICATE_BUDGET');
      await tx.budget.createMany({
        data: periods.map((period) => ({
          userId: session.userId,
          category: canonicalCategory,
          limitAmount: new Prisma.Decimal(limitAmount),
          ...period,
        })),
      });
    });
    return apiSuccess({ createdCount: durationMonths }, 201);
  } catch (error) {
    if ((error instanceof Error && error.message === 'DUPLICATE_BUDGET')
      || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) {
      return apiError('CONFLICT', 'Anggaran untuk kategori ini sudah ada pada salah satu bulan yang dipilih', 409);
    }
    console.error('Create Budget Range API Error:', error);
    return apiError('INTERNAL_ERROR', 'Gagal membuat anggaran', 500);
  }
}
