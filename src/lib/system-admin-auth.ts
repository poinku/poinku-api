import crypto from 'crypto';
import { cookies } from 'next/headers';
import type { PlanCode, SubscriptionStatus } from '@prisma/client';
import prisma from './prisma';
import {
  PLAN_LIMITS,
  getCurrentMonthStart,
  getEffectiveLimits,
} from './plans';

export const SYSTEM_ADMIN_COOKIE = 'poinku_system_admin_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

function getAdminSecret(): string {
  return process.env.SYSTEM_ADMIN_SECRET || process.env.SYSTEM_ADMIN_PASSWORD || 'poinku-dev-system-admin-secret';
}

export function getConfiguredAdminPassword(): string {
  return process.env.SYSTEM_ADMIN_PASSWORD || 'admin123';
}

export function verifySystemAdminPassword(input: string): boolean {
  const expected = getConfiguredAdminPassword();
  const a = Buffer.from(input);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createSystemAdminToken(): { token: string; expiresAt: Date } {
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const payload = `${expiresAt.getTime()}.${crypto.randomBytes(16).toString('hex')}`;
  const sig = crypto
    .createHmac('sha256', getAdminSecret())
    .update(payload)
    .digest('hex');
  return {
    token: `${payload}.${sig}`,
    expiresAt,
  };
}

export function verifySystemAdminToken(token: string | undefined): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;

  const [expiresStr, nonce, sig] = parts;
  const expiresAtMs = Number(expiresStr);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    return false;
  }

  const payload = `${expiresStr}.${nonce}`;
  const expectedSig = crypto
    .createHmac('sha256', getAdminSecret())
    .update(payload)
    .digest('hex');

  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function isSystemAdminAuthenticated(): Promise<boolean> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SYSTEM_ADMIN_COOKIE)?.value;
  return verifySystemAdminToken(token);
}

export interface SystemAdminOverview {
  stats: {
    merchantsCount: number;
    paidMerchantsCount: number;
    estimatedMrrIdr: number;
    totalWaCreditsOutstanding: number;
    customersCount: number;
    emailAccountsCount: number;
    boundPhonesCount: number;
    totalActivePoints: number;
    totalLifetimePoints: number;
    claimedTokensCount: number;
    pendingTokensCount: number;
    redemptionsCount: number;
    notificationsSentCount: number;
    notificationsFailedCount: number;
  };
  merchants: Array<{
    id: string;
    name: string;
    slug: string;
    logoUrl: string | null;
    primaryColor: string;
    email: string | null;
    phone: string | null;
    qrExpiryMinutes: number;
    hasFonnteToken: boolean;
    hasApiKey: boolean;
    apiKeyPreview: string | null;
    plan: PlanCode;
    effectivePlan: PlanCode;
    subscriptionStatus: SubscriptionStatus;
    planExpiresAt: string | null;
    billingNotes: string | null;
    waMonthlyAllowance: number;
    waAllowanceRemaining: number;
    waBonusCredits: number;
    waAllowanceResetAt: string | null;
    monthlyClaimsUsed: number;
    monthlyClaimsLimit: number | null;
    overrideMonthlyClaims: number | null;
    overrideMaxPromotions: number | null;
    overrideMaxRewards: number | null;
    createdAt: string;
    counts: {
      wallets: number;
      pointSystems: number;
      rewards: number;
      claimTokens: number;
      redemptions: number;
    };
  }>;
  customerAccounts: Array<{
    id: string;
    email: string;
    name: string | null;
    createdAt: string;
    phones: Array<{
      id: string;
      phone: string;
      label: string | null;
      createdAt: string;
    }>;
  }>;
  recentClaims: Array<{
    id: string;
    token: string;
    merchantName: string;
    pointSystemName: string;
    points: number;
    transactionAmount: number;
    billReference: string | null;
    status: string;
    claimedByPhone: string | null;
    claimedAt: string | null;
    createdAt: string;
  }>;
  recentRedemptions: Array<{
    id: string;
    voucherCode: string;
    merchantName: string;
    rewardTitle: string;
    customerPhone: string;
    pointsSpent: number;
    status: string;
    expiresAt: string;
    createdAt: string;
  }>;
  notificationLogs: Array<{
    id: string;
    phone: string;
    provider: string;
    status: string;
    message: string;
    apiResponse: string | null;
    createdAt: string;
  }>;
}

export async function getSystemAdminOverview(): Promise<SystemAdminOverview> {
  const monthStart = getCurrentMonthStart();

  const [
    merchants,
    monthlyClaimGroups,
    customersCount,
    customerAccounts,
    boundPhonesCount,
    walletAgg,
    claimedTokensCount,
    pendingTokensCount,
    redemptionsCount,
    notificationsSentCount,
    notificationsFailedCount,
    recentClaims,
    recentRedemptions,
    notificationLogs,
  ] = await Promise.all([
    prisma.merchant.findMany({
      include: {
        _count: {
          select: {
            wallets: true,
            pointSystems: true,
            rewards: true,
            claimTokens: true,
            redemptions: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.claimToken.groupBy({
      by: ['merchantId'],
      where: {
        status: 'CLAIMED',
        claimedAt: { gte: monthStart },
      },
      _count: { _all: true },
    }),
    prisma.customer.count(),
    prisma.customerAccount.findMany({
      include: {
        phoneLinks: {
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
    prisma.customerPhoneLink.count(),
    prisma.customerWallet.aggregate({
      _sum: {
        totalPoints: true,
        lifetimePoints: true,
      },
    }),
    prisma.claimToken.count({ where: { status: 'CLAIMED' } }),
    prisma.claimToken.count({ where: { status: 'PENDING' } }),
    prisma.redemption.count(),
    prisma.notificationLog.count({ where: { status: 'SENT' } }),
    prisma.notificationLog.count({ where: { status: 'FAILED' } }),
    prisma.claimToken.findMany({
      include: {
        merchant: { select: { name: true } },
        pointSystem: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
    prisma.redemption.findMany({
      include: {
        merchant: { select: { name: true } },
        reward: { select: { title: true } },
        customer: { select: { phone: true, email: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
    prisma.notificationLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
  ]);

  const monthlyClaimsByMerchant = new Map<string, number>();
  for (const row of monthlyClaimGroups) {
    monthlyClaimsByMerchant.set(row.merchantId, row._count._all);
  }

  let paidMerchantsCount = 0;
  let estimatedMrrIdr = 0;
  let totalWaCreditsOutstanding = 0;

  const merchantRows = merchants.map((m) => {
    const limits = getEffectiveLimits(m);
    if (limits.effectivePlan !== 'STARTER') {
      paidMerchantsCount += 1;
      estimatedMrrIdr += PLAN_LIMITS[limits.effectivePlan].monthlyPriceIdr;
    }
    totalWaCreditsOutstanding += m.waAllowanceRemaining + m.waBonusCredits;

    return {
      id: m.id,
      name: m.name,
      slug: m.slug,
      logoUrl: m.logoUrl,
      primaryColor: m.primaryColor,
      email: m.email,
      phone: m.phone,
      qrExpiryMinutes: m.qrExpiryMinutes,
      hasFonnteToken: Boolean(m.fonnteToken && m.fonnteToken.trim().length > 0),
      hasApiKey: Boolean(m.apiKey),
      apiKeyPreview: m.apiKey ? `${m.apiKey.slice(0, 12)}••••${m.apiKey.slice(-4)}` : null,
      plan: m.plan,
      effectivePlan: limits.effectivePlan,
      subscriptionStatus: m.subscriptionStatus,
      planExpiresAt: m.planExpiresAt ? m.planExpiresAt.toISOString() : null,
      billingNotes: m.billingNotes,
      waMonthlyAllowance: m.waMonthlyAllowance,
      waAllowanceRemaining: m.waAllowanceRemaining,
      waBonusCredits: m.waBonusCredits,
      waAllowanceResetAt: m.waAllowanceResetAt ? m.waAllowanceResetAt.toISOString() : null,
      monthlyClaimsUsed: monthlyClaimsByMerchant.get(m.id) ?? 0,
      monthlyClaimsLimit: limits.maxMonthlyClaims,
      overrideMonthlyClaims: m.overrideMonthlyClaims,
      overrideMaxPromotions: m.overrideMaxPromotions,
      overrideMaxRewards: m.overrideMaxRewards,
      createdAt: m.createdAt.toISOString(),
      counts: m._count,
    };
  });

  return {
    stats: {
      merchantsCount: merchants.length,
      paidMerchantsCount,
      estimatedMrrIdr,
      totalWaCreditsOutstanding,
      customersCount,
      emailAccountsCount: customerAccounts.length,
      boundPhonesCount,
      totalActivePoints: walletAgg._sum.totalPoints ?? 0,
      totalLifetimePoints: walletAgg._sum.lifetimePoints ?? 0,
      claimedTokensCount,
      pendingTokensCount,
      redemptionsCount,
      notificationsSentCount,
      notificationsFailedCount,
    },
    merchants: merchantRows,
    customerAccounts: customerAccounts.map((acc) => ({
      id: acc.id,
      email: acc.email || '(WhatsApp Only)',
      name: acc.name,
      createdAt: acc.createdAt.toISOString(),
      phones: acc.phoneLinks.map((p) => ({
        id: p.id,
        phone: p.phone,
        label: p.label,
        createdAt: p.createdAt.toISOString(),
      })),
    })),
    recentClaims: recentClaims.map((c) => ({
      id: c.id,
      token: c.token,
      merchantName: c.merchant.name,
      pointSystemName: c.pointSystem.name,
      points: c.points,
      transactionAmount: c.transactionAmount,
      billReference: c.billReference,
      status: c.status,
      claimedByPhone: c.claimedByPhone,
      claimedAt: c.claimedAt ? c.claimedAt.toISOString() : null,
      createdAt: c.createdAt.toISOString(),
    })),
    recentRedemptions: recentRedemptions.map((r) => ({
      id: r.id,
      voucherCode: r.voucherCode,
      merchantName: r.merchant.name,
      rewardTitle: r.reward.title,
      customerPhone: r.customer.phone || r.customer.email || '-',
      pointsSpent: r.pointsSpent,
      status: r.status,
      expiresAt: r.expiresAt.toISOString(),
      createdAt: r.createdAt.toISOString(),
    })),
    notificationLogs: notificationLogs.map((n) => ({
      id: n.id,
      phone: n.phone,
      provider: n.provider,
      status: n.status,
      message: n.message,
      apiResponse: n.apiResponse,
      createdAt: n.createdAt.toISOString(),
    })),
  };
}
