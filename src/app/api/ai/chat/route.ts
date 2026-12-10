import { NextRequest } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { apiSuccess, apiError } from '@/lib/api-response';
import { AIChatRequestSchema, type GrokStructuredResponse, type GrokUserContext, normalizeGrokResponse } from '@/lib/ai/ai.schemas';
import { callGrok, GrokConfigurationError, GrokRateLimitError, GrokApiError, isGrokConfigured, getActiveProvider } from '@/lib/ai/grok';
import { FINAI_GROK_MODEL, FINAI_XAI_MODEL } from '@/lib/ai/ai.prompts';
import { buildFinancialContext, calculateFinancialPlan, type PlanningGoalInput } from '@/lib/ai/financial-calculations';
import { findTransactionCategory, getTransactionCategoryLabel, normalizeCategoryKey, EXPENSE_CATEGORIES } from '@/lib/categories';

// ---------------------------------------------------------------------------
// POST /api/ai/chat â€” Grok-powered FinAI Assistant
// ---------------------------------------------------------------------------

export const maxDuration = 60;

function safeNum(value: unknown): number {
  let num: number;
  if (typeof value === 'number') {
    num = value;
  } else if (typeof value === 'string') {
    num = Number(value);
  } else if (value !== null && value !== undefined && typeof value === 'object') {
    num = Number(value);
  } else {
    num = NaN;
  }
  return Number.isFinite(num) ? num : 0;
}

function collectGoalDetails(message: string, history: { role: 'user' | 'assistant'; content: string }[]) {
  const lastAssistant = [...history].reverse().find((item) => item.role === 'assistant')?.content ?? '';
  const continuing = /(?:nama target tabungan|nominal target|berapa lama (?:kamu )?ingin menabung)/i.test(lastAssistant);
  const goalRequest = /(?:buat|bikin|membuat|rencana|merencanakan|mau|ingin).{0,45}(?:tabungan|target|nabung|menabung|beli)/i.test(message)
    || /(?:tabungan|target|nabung|menabung|beli).{0,45}(?:baru|untuk|dalam)/i.test(message);
  if (!goalRequest && !continuing) return null;

  const userMessages = continuing
    ? [...history.filter((item) => item.role === 'user').slice(-3).map((item) => item.content), message]
    : [message];
  const combined = userMessages.join(' ');
  const namePromptIndex = history.findLastIndex((item) => item.role === 'assistant' && /nama target tabungan/i.test(item.content));
  const savedName = namePromptIndex >= 0 ? history.slice(namePromptIndex + 1).find((item) => item.role === 'user')?.content ?? '' : '';
  const nameAnswer = /nama target tabungan/i.test(lastAssistant) ? message.trim() : savedName;
  const named = combined.match(/(?:beli|untuk|target(?: tabungan)?(?: baru)?|tabungan(?: baru)?)\s+(.+?)(?=\s+(?:rp\s*\d|\d[\d.,]*\s*(?:juta|jt|ribu|rb|bulan|tahun|minggu))|[.,!?]|$)/i);
  const targetName = (nameAnswer || named?.[1] || '')
    .replace(/^(?:tabungan|target|baru|untuk)\s+/i, '')
    .replace(/\s+(?:dalam|selama)\s*$/i, '')
    .trim();
  const hasName = targetName.length > 1 && !/^(?:tabungan|target|baru|menabung|nabung|apa saja)$/i.test(targetName);
  const amountMatch = combined.match(/(?:rp\s*\d[\d.,]*|\d[\d.,]*\s*(?:juta|jt|ribu|rb|k)\b|\d[\d.,]*\b(?=\s*$))/i);
  const amountText = amountMatch?.[0] ?? '';
  const amountValue = amountText.match(/\d[\d.,]*/)?.[0];
  const amount = amountValue
    ? Number(amountValue.replace(/[.,]/g, '')) * (/(?:juta|jt)/i.test(amountText) ? 1_000_000 : /(?:ribu|rb|k)/i.test(amountText) ? 1_000 : 1)
    : 0;
  const duration = combined.match(/\b\d+\s*(?:bulan|tahun|minggu)\b/i);

  const draftTitle = hasName ? `Target ${targetName}` : 'Target tabungan baru';
  const draftDetails = [
    ...(amount > 0 ? [{ label: 'Nominal', value: `Rp ${amount.toLocaleString('id-ID')}` }] : []),
  ];
  if (!hasName) return { clarification: createClarification('Apa nama target tabungan?', null, { title: draftTitle, details: draftDetails, missing: 'Nama target' }), planningMessage: combined, targetName, amount };
  if (amount <= 0) return { clarification: createClarification('Berapa nominal target tabungan?', null, { title: draftTitle, details: draftDetails, missing: 'Nominal target' }), planningMessage: combined, targetName, amount };
  if (!duration) return { clarification: createClarification('Berapa lama ingin menabung?', null, { title: draftTitle, details: draftDetails, missing: 'Durasi' }), planningMessage: combined, targetName, amount };
  return { clarification: null, planningMessage: combined, targetName, amount };
}

function collectBudgetDetails(message: string, history: { role: 'user' | 'assistant'; content: string }[]) {
  const lastAssistant = [...history].reverse().find((item) => item.role === 'assistant')?.content ?? '';
  const continuing = /(?:kategori anggaran|batas anggaran|periode anggaran|untuk bulan apa)/i.test(lastAssistant);
  const requesting = /(?:buat|bikin|tambahkan|atur|pasang|membuat).{0,35}(?:anggaran|budget)|(?:anggaran|budget).{0,35}baru/i.test(message);
  if (!requesting && !continuing) return null;

  const combined = (continuing
    ? [...history.filter((item) => item.role === 'user').slice(-3).map((item) => item.content), message]
    : [message]).join(' ');
  const category = EXPENSE_CATEGORIES.find((item) =>
    [item.id, item.label, item.shortLabel, ...item.aliases, ...(item.id === 'food' ? ['makan'] : [])].some((alias) =>
      new RegExp(`(^|[^a-z])${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`, 'i').test(combined)
    )
  );
  const statedAmount = combined.match(/(?:rp\s*\d[\d.,]*|\d[\d.,]*\s*(?:juta|jt|ribu|rb|k)\b)/i)?.[0];
  const amountText = statedAmount ?? (/batas anggaran/i.test(lastAssistant) && /^\s*\d[\d.,]*\s*$/.test(message) ? message.trim() : '');
  const amountValue = amountText.match(/\d[\d.,]*/)?.[0];
  const limitAmount = amountValue
    ? Number(amountValue.replace(/[.,]/g, '')) * (/(?:juta|jt)/i.test(amountText) ? 1_000_000 : /(?:ribu|rb|k)/i.test(amountText) ? 1_000 : 1)
    : 0;
  const currentPeriod = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jakarta', year: 'numeric', month: 'numeric' })
    .formatToParts(new Date());
  const currentMonthNumber = Number(currentPeriod.find((part) => part.type === 'month')?.value);
  const currentYear = Number(currentPeriod.find((part) => part.type === 'year')?.value);
  const monthNames = ['januari', 'februari', 'maret', 'april', 'mei', 'juni', 'juli', 'agustus', 'september', 'oktober', 'november', 'desember'];
  const namedMonth = monthNames.findIndex((name) => new RegExp(`\\b${name}\\b`, 'i').test(combined));
  const nextMonth = /bulan depan/i.test(combined);
  const currentMonth = /bulan ini/i.test(combined);
  const durationMatch = combined.match(/\b(\d+)\s*(bulan|tahun)\b/i);
  const durationMonths = durationMatch
    ? Number(durationMatch[1]) * (durationMatch[2].toLowerCase() === 'tahun' ? 12 : 1)
    : 1;
  const hasDuration = Boolean(durationMatch);
  const month = namedMonth >= 0 ? namedMonth + 1 : nextMonth ? currentMonthNumber % 12 + 1 : currentMonth || hasDuration ? currentMonthNumber : 0;
  const explicitYear = combined.match(/\b20\d{2}\b/);
  const year = explicitYear
    ? Number(explicitYear[0])
    : nextMonth && currentMonthNumber === 12 || namedMonth >= 0 && namedMonth + 1 < currentMonthNumber
      ? currentYear + 1
      : currentYear;

  const draftTitle = category ? `Anggaran ${category.shortLabel}` : 'Anggaran baru';
  const draftDetails = [
    ...(limitAmount > 0 ? [{ label: 'Batas', value: `Rp ${limitAmount.toLocaleString('id-ID')}` }] : []),
    ...(month && hasDuration ? [{ label: 'Periode', value: `${durationMonths} bulan` }] : []),
  ];
  if (!category) return { clarification: createClarification('Kategori anggaran apa?', null, { title: draftTitle, details: draftDetails, missing: 'Kategori' }) };
  if (limitAmount <= 0) return { clarification: createClarification('Berapa batas anggaran?', null, { title: draftTitle, details: draftDetails, missing: 'Batas anggaran' }) };
  if (!month) return { clarification: createClarification('Untuk bulan apa?', null, { title: draftTitle, details: draftDetails, missing: 'Periode' }) };
  if (durationMonths < 1 || durationMonths > 60) return { clarification: createClarification('Durasi anggaran maksimal 60 bulan.', null, { title: draftTitle, details: draftDetails, missing: 'Periode' }) };
  return { clarification: null, category: category.id, limitAmount, month, year, durationMonths };
}

function extractPlanningIntent(message: string, context: GrokUserContext): {
  shouldPlan: boolean;
  targetName: string;
  targetAmount: number;
  currentAmount: number;
  durationMonths?: number;
  relatedGoal: PlanningGoalInput | null;
} | null {
  const lower = message.toLowerCase();

  const planningKeywords = [
    'beli', 'nabung', 'target', 'ingin', 'mau', 'capai', 'realisasikan',
    'laptop', 'motor', 'mobil', 'kuliah', 'rumah', 'liburan', 'investasi',
    'tabung', 'menabung', 'perencanaan', 'plan', 'rencana'
  ];

  if (!planningKeywords.some((keyword) => lower.includes(keyword))) return null;

  const amountPatterns = [
    /(\d+)\s*juta/i,
    /(\d+)\s*jt/i,
    /(\d+)\s*miliar/i,
    /(\d+)\s*000\s*000/i,
    /rp\s*(\d+)/i,
  ];

  let targetAmount = 0;
  for (const pattern of amountPatterns) {
    const match = message.match(pattern);
    if (match) {
      const num = parseInt(match[1], 10);
      if (num > 0) {
        targetAmount = num * (pattern.source.includes('juta') ? 1000000 : pattern.source.includes('miliar') ? 1000000000 : 1);
        break;
      }
    }
  }

  if (targetAmount <= 0) return null;

  let durationMonths: number | undefined;
  const monthMatch = message.match(/(\d+)\s*bulan/i);
  const yearMatch = message.match(/(\d+)\s*tahun/i);
  const weekMatch = message.match(/(\d+)\s*minggu/i);

  if (monthMatch) durationMonths = parseInt(monthMatch[1], 10);
  else if (yearMatch) durationMonths = parseInt(yearMatch[1], 10) * 12;
  else if (weekMatch) durationMonths = Math.max(1, Math.ceil(parseInt(weekMatch[1], 10) / 4));

  const targetName =
    message
      .replace(/[0-9]+\s*(juta|jt|miliar|bulan|tahun|minggu|rp)/gi, '')
      .replace(/mau|ingin|beli|nabung|target|capai|realisasikan|untuk|dengan|dalam|dari|sampai/gi, '')
      .trim()
      .slice(0, 50) || 'Target Keuangan';

  const goals: PlanningGoalInput[] = (context.goals || []).map((g) => ({
    id: g.id,
    name: g.name,
    category: g.category,
    targetAmount: safeNum(g.targetAmount),
    currentAmount: safeNum(g.currentAmount),
    deadline: g.deadline ?? null,
  }));

  const relatedGoal = goals.find((g) => lower.includes(g.name.toLowerCase()) || g.name.toLowerCase().includes(lower.split(' ')[0])) ?? null;

  return {
    shouldPlan: true,
    targetName: relatedGoal?.name || targetName || 'Target Keuangan',
    targetAmount: relatedGoal ? Math.max(0, relatedGoal.targetAmount - (relatedGoal.currentAmount ?? 0)) : targetAmount,
    currentAmount: relatedGoal?.currentAmount ?? 0,
    durationMonths,
    relatedGoal,
  };
}

function createFinancialPlanResponse(plan: {
  targetName: string;
  targetAmount: string;
  currentAmount: string;
  remainingAmount: string;
  durationMonths: number;
  requiredMonthlySaving: string;
  monthlyIncome: string;
  monthlyExpense: string;
  monthlyNetCashFlow: string;
  requiredPercentageOfNet: number;
  feasibility: 'realistic' | 'tight' | 'unlikely' | 'insufficient_data';
  assumptions: string[];
  relatedGoalId?: string | null;
}, message?: string): GrokStructuredResponse {
  return {
    type: 'financial_plan',
    message: message ?? 'Berikut rencana tabungan bulanan untuk mencapai target tersebut.',
    data: {
      targetName: plan.targetName,
      targetAmount: plan.targetAmount,
      currentAmount: plan.currentAmount,
      remainingAmount: plan.remainingAmount,
      durationMonths: plan.durationMonths,
      requiredMonthlySaving: plan.requiredMonthlySaving,
      monthlyIncome: plan.monthlyIncome,
      monthlyExpense: plan.monthlyExpense,
      monthlyNetCashFlow: plan.monthlyNetCashFlow,
      requiredPercentageOfNet: plan.requiredPercentageOfNet,
      feasibility: plan.feasibility,
      assumptions: plan.assumptions,
      relatedGoalId: plan.relatedGoalId ?? undefined,
    },
    payload: {},
  };
}

function createClarification(
  message: string,
  relatedGoal?: PlanningGoalInput | null,
  draft?: { title: string; details: { label: string; value: string }[]; missing: string }
): GrokStructuredResponse {
  return {
    type: 'clarification',
    message,
    data: {
      ...(relatedGoal?.id ? {
          relatedGoalId: relatedGoal.id,
          newGoalHref: '/app/goals?new=true',
          newGoalLabel: 'Buat target baru',
          existingGoalName: relatedGoal.name,
        } : {}),
      ...(draft ? { draft } : {}),
    },
  };
}

function resolvePlannedGoal(structured: GrokStructuredResponse, goals: PlanningGoalInput[]): PlanningGoalInput | undefined {
  const relatedId = (structured as any).data?.relatedGoalId as string | null | undefined;
  const existing = goals.find((g) => g.id && g.id === relatedId);
  if (existing) return existing;

  const name = typeof (structured as any).data?.targetName === 'string' ? (structured as any).data.targetName.trim() : '';
  if (!name) return undefined;
  return goals.find((g) => g.name.toLowerCase() === name.toLowerCase());
}

function buildFallbackPlan(
  targetName: string,
  targetAmount: number,
  currentAmount: number,
  durationMonths: number | undefined,
  deadline: string | null | undefined,
  monthlyIncome: number,
  monthlyExpense: number,
  relatedGoal: PlanningGoalInput | null | undefined
): { plan: Awaited<ReturnType<typeof calculateFinancialPlan>>; clarification: GrokStructuredResponse | null } {
  if (!durationMonths) {
    return { plan: null as any, clarification: createClarification(`Untuk merencanakan ${targetName || 'target ini'}, berapa lama kamu ingin menabung? Sebutkan dalam bulan atau tahun, misal "dalam 12 bulan" atau "2 tahun".`, null) };
  }

  if (relatedGoal?.id) {
    return { plan: null as any, clarification: createClarification(`Kamu sudah punya target "${relatedGoal.name}" dengan sisa target Rp ${Number(relatedGoal.targetAmount - relatedGoal.currentAmount).toLocaleString('id-ID')}. Mau tambah setoran ke target itu, atau buat target baru?`, relatedGoal) };
  }

  const plan = calculateFinancialPlan({
    targetName,
    targetAmount,
    currentAmount,
    durationMonths,
    deadline: deadline ?? null,
    monthlyIncome,
    monthlyExpense,
    relatedGoal: relatedGoal ?? undefined,
  });

  return { plan, clarification: null };
}

export async function POST(request: NextRequest) {
  const session = await getCurrentUser();
  if (!session) {
    return apiError('UNAUTHORIZED', 'Silakan masuk terlebih dahulu', 401);
  }

  if (!isGrokConfigured()) {
    return apiError('INTERNAL_ERROR', 'FinAI Assistant belum dikonfigurasi. Hubungi administrator.', 500);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError('VALIDATION_ERROR', 'Format request tidak valid', 400);
  }

  const parsed = AIChatRequestSchema.safeParse(body);
  if (!parsed.success) {
    return apiError('VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Data tidak valid', 400, parsed.error.flatten().fieldErrors);
  }

  const { message, history } = parsed.data;

  const lastAssistant = [...history].reverse().find((item) => item.role === 'assistant')?.content ?? '';
  if (/^(?:(?:ngg?ak|gak|ga|tidak|enggak)\s+jadi|batal|cancel)\b/i.test(message.trim())
    && /(?:kategori anggaran|batas anggaran|periode anggaran|nama target tabungan|nominal target|berapa lama)/i.test(lastAssistant)) {
    return apiSuccess({ response: { type: 'text', message: 'Dibatalkan.' } });
  }

  const budgetDetails = collectBudgetDetails(message, history);
  if (budgetDetails?.clarification) {
    return apiSuccess({ response: budgetDetails.clarification });
  }
  if (budgetDetails && budgetDetails.category && budgetDetails.limitAmount && budgetDetails.month && budgetDetails.year) {
    const periods = Array.from({ length: budgetDetails.durationMonths }, (_, index) => {
      const date = new Date(budgetDetails.year, budgetDetails.month - 1 + index, 1);
      return { month: date.getMonth() + 1, year: date.getFullYear() };
    });
    const existingBudget = await prisma.budget.findFirst({
      where: {
        userId: session.userId,
        category: budgetDetails.category,
        OR: periods,
      },
      select: { limitAmount: true, month: true, year: true },
    });
    if (existingBudget) {
      const period = new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric' })
        .format(new Date(existingBudget.year, existingBudget.month - 1, 1));
      return apiSuccess({ response: createClarification(
        `Anggaran ${getTransactionCategoryLabel(budgetDetails.category)} untuk ${period} sudah ada dengan batas Rp ${Number(existingBudget.limitAmount).toLocaleString('id-ID')}. Sebut periode anggaran lain jika ingin membuat yang baru.`
      ) });
    }
    return apiSuccess({ response: {
      type: 'budget_draft',
      message: 'Tinjau anggaran sebelum disimpan.',
      data: {
        category: budgetDetails.category,
        limitAmount: budgetDetails.limitAmount,
        month: budgetDetails.month,
        year: budgetDetails.year,
        durationMonths: budgetDetails.durationMonths,
      },
    } });
  }

  const goalDetails = collectGoalDetails(message, history);
  if (goalDetails?.clarification) {
    return apiSuccess({ response: goalDetails.clarification });
  }
  const planningMessage = goalDetails?.planningMessage ?? message;

  let context: GrokUserContext;
  try {
    context = await buildFinancialContext(session.userId);
  } catch (err) {
    console.error('AI chat: failed to build user context', err);
    context = {
      wallets: [],
      goals: [],
      budgets: [],
      recentTransactions: [],
      currentDate: new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }),
      financialSummary: undefined,
      categoryTotals: undefined,
      trend: undefined,
    };
  }

  if (goalDetails && !goalDetails.clarification) {
    const existingGoal = context.goals?.find((goal) => goal.name.toLowerCase() === goalDetails.targetName.toLowerCase());
    if (existingGoal) {
      return apiSuccess({ response: createClarification(`Kamu sudah punya target "${existingGoal.name}". Mau tambah setoran ke target itu, atau buat target baru?`, {
        id: existingGoal.id,
        name: existingGoal.name,
        targetAmount: safeNum(existingGoal.targetAmount),
        currentAmount: safeNum(existingGoal.currentAmount),
        deadline: existingGoal.deadline ?? null,
      }) });
    }
    const durationMatch = goalDetails.planningMessage.match(/(\d+)\s*(bulan|tahun|minggu)/i)!;
    const durationMonths = durationMatch[2].toLowerCase() === 'tahun'
      ? Number(durationMatch[1]) * 12
      : durationMatch[2].toLowerCase() === 'minggu'
        ? Math.max(1, Math.ceil(Number(durationMatch[1]) / 4))
        : Number(durationMatch[1]);
    const plan = calculateFinancialPlan({
      targetName: goalDetails.targetName,
      targetAmount: goalDetails.amount,
      currentAmount: 0,
      durationMonths,
      deadline: null,
      monthlyIncome: safeNum(context.monthlyIncome),
      monthlyExpense: safeNum(context.monthlyExpense),
    });
    return apiSuccess({ response: createFinancialPlanResponse(plan) });
  }

  try {
    const grokResponse = await callGrok({ message: planningMessage, history, context });

    const normalized = normalizeGrokResponse(grokResponse);
    let structured: GrokStructuredResponse = normalized;

    if (structured.type === 'financial_action' && structured.action === 'goal_contribution' && (structured as any).payload) {
      const payload = (structured as any).payload;
      const goalName = typeof payload.goalName === 'string' ? payload.goalName.trim() : '';
      const matchedGoal = (context.goals || []).find((g) => g.name.toLowerCase() === goalName.toLowerCase() || (goalName && g.name.toLowerCase().includes(goalName.toLowerCase())));
      if (!matchedGoal) {
        const planningDetected = extractPlanningIntent(planningMessage, context);
        if (planningDetected && planningDetected.shouldPlan) {
          const relatedGoal = planningDetected.relatedGoal ?? null;
          const monthlyIncome = safeNum(context.monthlyIncome);
          const monthlyExpense = safeNum(context.monthlyExpense);
          const plan = calculateFinancialPlan({
            targetName: planningDetected.targetName,
            targetAmount: planningDetected.targetAmount,
            currentAmount: planningDetected.currentAmount,
            durationMonths: planningDetected.durationMonths ?? null,
            deadline: relatedGoal?.deadline ?? null,
            monthlyIncome,
            monthlyExpense,
            relatedGoal,
          });

          structured = {
            type: 'financial_plan',
            message: structured.message || 'Kamu belum punya target ini. Berikut rencananya sebelum saya simpan sebagai target.',
            data: {
              targetName: plan.targetName,
              targetAmount: plan.targetAmount,
              currentAmount: plan.currentAmount,
              remainingAmount: plan.remainingAmount,
              durationMonths: plan.durationMonths,
              requiredMonthlySaving: plan.requiredMonthlySaving,
              monthlyIncome: plan.monthlyIncome,
              monthlyExpense: plan.monthlyExpense,
              monthlyNetCashFlow: plan.monthlyNetCashFlow,
              requiredPercentageOfNet: plan.requiredPercentageOfNet,
              feasibility: plan.feasibility,
              assumptions: plan.assumptions,
              relatedGoalId: relatedGoal?.id ?? plan.relatedGoalId ?? null,
            },
            payload: {},
          };
        }
      }
    }

    const planningDetected = extractPlanningIntent(planningMessage, context);

    if (structured.type !== 'financial_plan' && planningDetected && planningDetected.shouldPlan) {
      const { clarification, plan } = buildFallbackPlan(
        planningDetected.targetName,
        planningDetected.targetAmount,
        planningDetected.currentAmount,
        planningDetected.durationMonths,
        planningDetected.relatedGoal?.deadline ?? null,
        safeNum(context.monthlyIncome),
        safeNum(context.monthlyExpense),
        planningDetected.relatedGoal
      );

      if (clarification) {
        structured = clarification;
      } else if (plan) {
        structured = createFinancialPlanResponse(plan, structured.message || 'Berikut rencana tabungan bulanan untuk mencapai target tersebut.');
      }
    } else if (structured.type === 'financial_plan' && structured.data && typeof structured.data.targetName === 'string' && typeof structured.data.targetAmount === 'string') {
      const planningGoals: PlanningGoalInput[] = (context.goals || []).map((g) => ({
        id: g.id,
        name: g.name,
        category: g.category,
        targetAmount: safeNum(g.targetAmount),
        currentAmount: safeNum(g.currentAmount),
        deadline: g.deadline ?? null,
      }));
      const related = resolvePlannedGoal(structured, planningGoals);

      const targetAmount = safeNum(structured.data.targetAmount);
      const currentAmount = structured.data.currentAmount ? safeNum(structured.data.currentAmount) : related?.currentAmount ?? 0;
      const monthlyIncome = safeNum(context.monthlyIncome);
      const monthlyExpense = safeNum(context.monthlyExpense);
      const durationMonths = structured.data.durationMonths ?? null;

      if (related?.id) {
        const clarification = createClarification(`Kamu sudah punya target "${related.name}" dengan sisa Rp ${Number(Math.max(0, targetAmount - currentAmount)).toLocaleString('id-ID')}. Mau lanjut setoran ke target itu, atau buat target baru?`, related);
        if (clarification) {
          structured = clarification;
        } else {
          const plan = calculateFinancialPlan({
            targetName: structured.data.targetName,
            targetAmount,
            currentAmount,
            durationMonths,
            deadline: (structured.data as any).deadline ?? related?.deadline ?? null,
            monthlyIncome,
            monthlyExpense,
            relatedGoal: related,
          });
          structured = createFinancialPlanResponse(plan, structured.message);
        }
      } else if (!durationMonths) {
        structured = createClarification(`Berapa lama kamu ingin menabung untuk ${structured.data.targetName}? Sebutkan durasi dalam bulan atau tahun.`, null);
      } else {
        const plan = calculateFinancialPlan({
          targetName: structured.data.targetName,
          targetAmount,
          currentAmount,
          durationMonths,
          deadline: (structured.data as any).deadline ?? null,
          monthlyIncome,
          monthlyExpense,
          relatedGoal: related ?? undefined,
        });
        structured = createFinancialPlanResponse(plan, structured.message);
      }
    }

    // Resolve and enrich budget queries with real user data from context
    const queryLower = message.toLowerCase();
    const mentionsExpenseCategory = EXPENSE_CATEGORIES.some((c) =>
      c.aliases.some((alias) => queryLower.includes(alias))
    );
    const isBudgetQuery =
      structured.type === 'budget' ||
      /ang+ar+an|budget/i.test(message) ||
      (/aman/i.test(message) && mentionsExpenseCategory);

    if (isBudgetQuery && context.budgets && context.budgets.length > 0 && structured.type !== 'financial_action') {
      const userBudgets = context.budgets;
      const matched =
        userBudgets.find((b) => {
          const cat = normalizeCategoryKey(b.category);
          if (queryLower.includes(cat) || queryLower.includes(b.category.toLowerCase())) return true;
          const meta = findTransactionCategory(cat);
          return meta ? meta.aliases.some((alias) => queryLower.includes(alias)) : false;
        }) ||
        userBudgets.find(
          (b) =>
            structured.type === 'budget' &&
            (structured.data as any)?.category &&
            normalizeCategoryKey(b.category) === normalizeCategoryKey((structured.data as any).category)
        ) ||
        userBudgets[0];

      if (matched) {
        const categoryLabel = getTransactionCategoryLabel(matched.category, 'short');

        const limit = safeNum(matched.limitAmount);
        const used = safeNum(matched.usedAmount);
        const remaining = safeNum(matched.remainingAmount || Math.max(0, limit - used));
        const pct = typeof matched.percentage === 'number' ? matched.percentage : limit > 0 ? Math.round((used / limit) * 100) : 0;

        structured = {
          type: 'budget',
          message: `Pos anggaran ${categoryLabel} saat ini ${pct >= 90 ? 'sudah melebihi/kritis' : pct >= 75 ? 'mendekati batas' : 'aman'} (${pct}% terpakai).`,
          data: {
            category: categoryLabel,
            limitAmount: limit.toString(),
            usedAmount: used.toString(),
            remainingAmount: remaining.toString(),
            percentage: pct,
            status: pct >= 90 ? 'critical' : pct >= 75 ? 'warning' : 'safe',
            period: context.financialSummary?.period || 'Bulan Ini',
          },
        };
      }
    }

    const activeProvider = getActiveProvider();
    const activeModel = activeProvider === 'groq' ? FINAI_GROK_MODEL : activeProvider === 'xai' ? FINAI_XAI_MODEL : 'unknown';
    return apiSuccess({
      response: structured,
      meta: {
        provider: activeProvider,
        model: activeModel,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    if (err instanceof GrokConfigurationError) {
      return apiError('INTERNAL_ERROR', 'FinAI Assistant belum dikonfigurasi.', 500);
    }
    if (err instanceof GrokRateLimitError) {
      return apiError('INTERNAL_ERROR', err.message, 429);
    }
    if (err instanceof GrokApiError) {
      const status = err.status === 401 ? 500 : err.status >= 400 && err.status < 500 ? err.status : 500;
      const safeStatus = err.status === 401 ? 500 : status;
      return apiError('INTERNAL_ERROR', err.message, safeStatus);
    }

    console.error('AI chat: unexpected error', err);
    return apiError('INTERNAL_ERROR', 'FinAI Assistant mengalami kendala. Coba lagi beberapa saat.', 500);
  }
}
