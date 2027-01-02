import { NextResponse } from 'next/server';
import type { Merchant, PlanCode, SubscriptionStatus } from '@prisma/client';
import prisma from './prisma';

export interface PlanDefinition {
  code: PlanCode;
  label: string;
  monthlyPriceIdr: number;
  annualPriceIdr: number;
  maxOutlets: number | null;
  maxActivePromotions: number | null;
  maxActiveRewards: number | null;
  maxMonthlyClaims: number | null;
  maxStaffMembers: number | null;
  allowAmountRatioPoin: boolean;
  allowPosApi: boolean;
  allowCustomQrExpiry: boolean;
  hidePoinkuBadge: boolean;
  includedWaMessages: number;
}

export const PLAN_LIMITS: Record<PlanCode, PlanDefinition> = {
  STARTER: {
    code: 'STARTER',
    label: 'Starter',
    monthlyPriceIdr: 0,
    annualPriceIdr: 0,
    maxOutlets: 1,
    maxActivePromotions: 1,
    maxActiveRewards: 2,
    maxMonthlyClaims: 150,
    maxStaffMembers: 1,
    allowAmountRatioPoin: false,
    allowPosApi: false,
    allowCustomQrExpiry: false,
    hidePoinkuBadge: false,
    includedWaMessages: 0,
  },
  GROWTH: {
    code: 'GROWTH',
    label: 'Growth',
    monthlyPriceIdr: 129_000,
    annualPriceIdr: 1_290_000,
    maxOutlets: 2,
    maxActivePromotions: 5,
    maxActiveRewards: 10,
    maxMonthlyClaims: 1_500,
    maxStaffMembers: 5,
    allowAmountRatioPoin: true,
    allowPosApi: false,
    allowCustomQrExpiry: true,
    hidePoinkuBadge: false,
    includedWaMessages: 300,
  },
  BUSINESS: {
    code: 'BUSINESS',
    label: 'Business',
    monthlyPriceIdr: 349_000,
    annualPriceIdr: 3_490_000,
    maxOutlets: null,
    maxActivePromotions: null,
    maxActiveRewards: null,
    maxMonthlyClaims: 10_000,
    maxStaffMembers: null,
    allowAmountRatioPoin: true,
    allowPosApi: true,
    allowCustomQrExpiry: true,
    hidePoinkuBadge: true,
    includedWaMessages: 1_500,
  },
};

export const PLAN_CODES: PlanCode[] = ['STARTER', 'GROWTH', 'BUSINESS'];
export const SUBSCRIPTION_STATUSES: SubscriptionStatus[] = [
  'ACTIVE',
  'TRIALING',
  'PAST_DUE',
  'CANCELLED',
];

const PAST_DUE_GRACE_MS = 7 * 24 * 60 * 60 * 1000; // 7-day grace window
const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

export function isValidPlanCode(value: unknown): value is PlanCode {
  return typeof value === 'string' && PLAN_CODES.includes(value as PlanCode);
}

export function isValidSubscriptionStatus(value: unknown): value is SubscriptionStatus {
  return (
    typeof value === 'string' &&
    SUBSCRIPTION_STATUSES.includes(value as SubscriptionStatus)
  );
}

type PlanMerchantFields = Pick<
  Merchant,
  | 'plan'
  | 'subscriptionStatus'
  | 'planExpiresAt'
  | 'overrideMonthlyClaims'
  | 'overrideMaxPromotions'
  | 'overrideMaxRewards'
>;

/**
 * Resolves the merchant's effective plan at runtime.
 * Expired paid plans fall back to STARTER (with a 7-day grace period when PAST_DUE).
 */
export function getEffectivePlan(
  merchant: Pick<Merchant, 'plan' | 'subscriptionStatus' | 'planExpiresAt'>,
  now: Date = new Date()
): PlanCode {
  if (merchant.plan === 'STARTER') return 'STARTER';
  if (merchant.subscriptionStatus === 'CANCELLED') return 'STARTER';

  if (merchant.planExpiresAt) {
    const expiryMs = merchant.planExpiresAt.getTime();
    if (merchant.subscriptionStatus === 'PAST_DUE') {
      if (now.getTime() > expiryMs + PAST_DUE_GRACE_MS) {
        return 'STARTER';
      }
    } else if (now.getTime() > expiryMs) {
      return 'STARTER';
    }
  }

  return merchant.plan;
}

export function getEffectiveLimits(
  merchant: PlanMerchantFields,
  now: Date = new Date()
): PlanDefinition & { effectivePlan: PlanCode } {
  const effectivePlan = getEffectivePlan(merchant, now);
  const base = PLAN_LIMITS[effectivePlan];
  return {
    ...base,
    effectivePlan,
    maxMonthlyClaims: merchant.overrideMonthlyClaims ?? base.maxMonthlyClaims,
    maxActivePromotions: merchant.overrideMaxPromotions ?? base.maxActivePromotions,
    maxActiveRewards: merchant.overrideMaxRewards ?? base.maxActiveRewards,
  };
}

export function getCurrentMonthStart(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
}

export function getNextMonthResetDate(now: Date = new Date()): Date {
  return new Date(now.getTime() + MONTH_MS);
}

/**
 * Counts ClaimTokens issued & claimed in the current calendar month (UTC) for a merchant.
 */
export async function countMonthlyClaimedTokens(
  merchantId: string,
  now: Date = new Date()
): Promise<number> {
  const monthStart = getCurrentMonthStart(now);
  return prisma.claimToken.count({
    where: {
      merchantId,
      status: 'CLAIMED',
      claimedAt: { gte: monthStart },
    },
  });
}

export async function countActivePromotions(
  merchantId: string,
  now: Date = new Date()
): Promise<number> {
  return prisma.promotion.count({
    where: {
      merchantId,
      isActive: true,
      endAt: { gte: now },
    },
  });
}

export async function countActiveRewards(
  merchantId: string,
  now: Date = new Date()
): Promise<number> {
  return prisma.reward.count({
    where: {
      merchantId,
      isActive: true,
      endAt: { gte: now },
    },
  });
}

/**
 * Determines the highest effective plan across all stores owned by a MerchantAccount.
 * Used for account-level limits like creating additional outlets.
 */
export async function getHighestPlanForAccount(accountId: string): Promise<{
  effectivePlan: PlanCode;
  maxOutlets: number | null;
  currentOutlets: number;
}> {
  const memberships = await prisma.merchantMember.findMany({
    where: { accountId, role: 'OWNER' },
    select: {
      merchant: {
        select: {
          plan: true,
          subscriptionStatus: true,
          planExpiresAt: true,
        },
      },
    },
  });

  const rank: Record<PlanCode, number> = {
    STARTER: 0,
    GROWTH: 1,
    BUSINESS: 2,
  };

  let best: PlanCode = 'STARTER';
  for (const m of memberships) {
    const eff = getEffectivePlan(m.merchant);
    if (rank[eff] > rank[best]) {
      best = eff;
    }
  }

  return {
    effectivePlan: best,
    maxOutlets: PLAN_LIMITS[best].maxOutlets,
    currentOutlets: memberships.length,
  };
}

export function planLimitErrorResponse(params: {
  code:
    | 'PLAN_LIMIT_REACHED'
    | 'MONTHLY_CLAIM_LIMIT_REACHED'
    | 'POS_API_PLAN_REQUIRED'
    | 'POIN_PLAN_REQUIRED'
    | 'OUTLET_LIMIT_REACHED'
    | 'QR_EXPIRY_PLAN_REQUIRED';
  message: string;
  upgradeTo: PlanCode;
  current?: number;
  limit?: number | null;
}) {
  return NextResponse.json(
    {
      success: false,
      error: params.message,
      code: params.code,
      upgradeTo: params.upgradeTo,
      current: params.current,
      limit: params.limit,
    },
    { status: 403 }
  );
}

export type WaCreditSource = 'ALLOWANCE' | 'BONUS';

/**
 * Atomically reserves 1 platform-managed WhatsApp message credit for a merchant.
 * Automatically resets `waAllowanceRemaining` if the monthly reset date has passed.
 * Consumes `waAllowanceRemaining` before `waBonusCredits`.
 */
export async function reservePlatformWaCredit(
  merchantId: string,
  reference?: string
): Promise<{
  allowed: boolean;
  source?: WaCreditSource;
  balanceAfter: number;
}> {
  const now = new Date();

  return prisma.$transaction(async (tx) => {
    const merchant = await tx.merchant.findUnique({
      where: { id: merchantId },
      select: {
        id: true,
        plan: true,
        subscriptionStatus: true,
        planExpiresAt: true,
        waMonthlyAllowance: true,
        waAllowanceRemaining: true,
        waAllowanceResetAt: true,
        waBonusCredits: true,
      },
    });

    if (!merchant) {
      return { allowed: false, balanceAfter: 0 };
    }

    let allowanceRemaining = merchant.waAllowanceRemaining;
    let monthlyAllowance = merchant.waMonthlyAllowance;
    let resetAt = merchant.waAllowanceResetAt;

    // Handle monthly allowance rollover
    if (resetAt && resetAt <= now) {
      const effectivePlan = getEffectivePlan(merchant, now);
      const nextAllowance = PLAN_LIMITS[effectivePlan].includedWaMessages;
      const prevRemaining = allowanceRemaining;

      monthlyAllowance = nextAllowance;
      allowanceRemaining = nextAllowance;
      resetAt = nextAllowance > 0 ? getNextMonthResetDate(now) : null;

      await tx.merchant.update({
        where: { id: merchantId },
        data: {
          waMonthlyAllowance: monthlyAllowance,
          waAllowanceRemaining: allowanceRemaining,
          waAllowanceResetAt: resetAt,
        },
      });

      if (prevRemaining > 0) {
        await tx.waCreditTransaction.create({
          data: {
            merchantId,
            type: 'EXPIRE_RESET',
            amount: -prevRemaining,
            balanceAfter: merchant.waBonusCredits,
            reference: 'Monthly allowance reset',
          },
        });
      }

      if (nextAllowance > 0) {
        await tx.waCreditTransaction.create({
          data: {
            merchantId,
            type: 'PLAN_GRANT',
            amount: nextAllowance,
            balanceAfter: nextAllowance + merchant.waBonusCredits,
            reference: `Monthly ${effectivePlan} allowance`,
          },
        });
      }
    }

    if (allowanceRemaining > 0) {
      const newAllowance = allowanceRemaining - 1;
      const balanceAfter = newAllowance + merchant.waBonusCredits;

      await tx.merchant.update({
        where: { id: merchantId },
        data: { waAllowanceRemaining: newAllowance },
      });

      await tx.waCreditTransaction.create({
        data: {
          merchantId,
          type: 'MESSAGE_DEBIT',
          amount: -1,
          balanceAfter,
          reference: reference || 'Platform WA send (allowance)',
        },
      });

      return { allowed: true, source: 'ALLOWANCE', balanceAfter };
    }

    if (merchant.waBonusCredits > 0) {
      const newBonus = merchant.waBonusCredits - 1;
      const balanceAfter = allowanceRemaining + newBonus;

      await tx.merchant.update({
        where: { id: merchantId },
        data: { waBonusCredits: newBonus },
      });

      await tx.waCreditTransaction.create({
        data: {
          merchantId,
          type: 'MESSAGE_DEBIT',
          amount: -1,
          balanceAfter,
          reference: reference || 'Platform WA send (bonus)',
        },
      });

      return { allowed: true, source: 'BONUS', balanceAfter };
    }

    return { allowed: false, balanceAfter: 0 };
  });
}

/**
 * Refunds 1 platform-managed WhatsApp credit when the upstream gateway send fails.
 */
export async function refundPlatformWaCredit(
  merchantId: string,
  source: WaCreditSource,
  reference?: string
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const merchant = await tx.merchant.findUnique({
      where: { id: merchantId },
      select: { waAllowanceRemaining: true, waBonusCredits: true },
    });
    if (!merchant) return;

    const newAllowance =
      source === 'ALLOWANCE' ? merchant.waAllowanceRemaining + 1 : merchant.waAllowanceRemaining;
    const newBonus = source === 'BONUS' ? merchant.waBonusCredits + 1 : merchant.waBonusCredits;

    await tx.merchant.update({
      where: { id: merchantId },
      data: {
        waAllowanceRemaining: newAllowance,
        waBonusCredits: newBonus,
      },
    });

    await tx.waCreditTransaction.create({
      data: {
        merchantId,
        type: 'MESSAGE_REFUND',
        amount: 1,
        balanceAfter: newAllowance + newBonus,
        reference: reference || 'Refund failed WA send',
      },
    });
  });
}
