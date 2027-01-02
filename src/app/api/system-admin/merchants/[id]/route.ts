import { NextRequest, NextResponse } from 'next/server';
import type { PlanCode, Prisma, SubscriptionStatus } from '@prisma/client';
import prisma from '@/lib/prisma';
import { generatePosApiKey } from '@/lib/pos-auth';
import {
  PLAN_LIMITS,
  getEffectiveLimits,
  getNextMonthResetDate,
  isValidPlanCode,
  isValidSubscriptionStatus,
} from '@/lib/plans';
import {
  getSystemAdminOverview,
  isSystemAdminAuthenticated,
} from '@/lib/system-admin-auth';

interface AdminMerchantPatchBody {
  qrExpiryMinutes?: number;
  apiKeyAction?: 'regenerate' | 'revoke';
  plan?: PlanCode;
  subscriptionStatus?: SubscriptionStatus;
  planExpiresAt?: string | null;
  extendDays?: number;
  waCreditTopup?: number;
  overrideMonthlyClaims?: number | null;
  overrideMaxPromotions?: number | null;
  overrideMaxRewards?: number | null;
  billingNotes?: string | null;
  billingAmountIdr?: number;
  billingPeriod?: string;
  billingReference?: string;
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authenticated = await isSystemAdminAuthenticated();
    if (!authenticated) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    const body = (await req.json()) as AdminMerchantPatchBody;
    const {
      qrExpiryMinutes,
      apiKeyAction,
      plan,
      subscriptionStatus,
      planExpiresAt,
      extendDays,
      waCreditTopup,
      overrideMonthlyClaims,
      overrideMaxPromotions,
      overrideMaxRewards,
      billingNotes,
      billingAmountIdr,
      billingPeriod,
      billingReference,
    } = body;

    const existing = await prisma.merchant.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: 'Merchant tidak ditemukan.' }, { status: 404 });
    }

    const now = new Date();
    const updateData: Prisma.MerchantUpdateInput = {};

    if (qrExpiryMinutes !== undefined) {
      const minutes = Number(qrExpiryMinutes);
      if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440) {
        return NextResponse.json(
          { error: 'Masa berlaku QR harus antara 1 hingga 1440 menit.' },
          { status: 400 }
        );
      }
      updateData.qrExpiryMinutes = Math.round(minutes);
    }

    let nextPlan: PlanCode = existing.plan;
    let nextStatus: SubscriptionStatus = existing.subscriptionStatus;
    let nextExpiresAt: Date | null = existing.planExpiresAt;
    let planOrStatusChanged = false;
    let planChanged = false;

    if (plan !== undefined) {
      if (!isValidPlanCode(plan)) {
        return NextResponse.json({ error: 'Plan tidak valid.' }, { status: 400 });
      }
      planChanged = plan !== existing.plan;
      planOrStatusChanged = planOrStatusChanged || planChanged;
      nextPlan = plan;
      updateData.plan = plan;

      if (planChanged) {
        updateData.planStartedAt = now;
        const includedWa = PLAN_LIMITS[plan].includedWaMessages;
        updateData.waMonthlyAllowance = includedWa;
        updateData.waAllowanceRemaining = includedWa;
        updateData.waAllowanceResetAt = includedWa > 0 ? getNextMonthResetDate(now) : null;

        if (plan === 'STARTER') {
          nextExpiresAt = null;
          updateData.planExpiresAt = null;
        }
      }
    }

    if (subscriptionStatus !== undefined) {
      if (!isValidSubscriptionStatus(subscriptionStatus)) {
        return NextResponse.json(
          { error: 'Status langganan tidak valid.' },
          { status: 400 }
        );
      }
      if (subscriptionStatus !== existing.subscriptionStatus) {
        planOrStatusChanged = true;
      }
      nextStatus = subscriptionStatus;
      updateData.subscriptionStatus = subscriptionStatus;
    }

    if (planExpiresAt !== undefined) {
      if (planExpiresAt === null || planExpiresAt === '') {
        nextExpiresAt = null;
        updateData.planExpiresAt = null;
      } else {
        const parsed = new Date(planExpiresAt);
        if (Number.isNaN(parsed.getTime())) {
          return NextResponse.json(
            { error: 'Tanggal kedaluwarsa paket tidak valid.' },
            { status: 400 }
          );
        }
        nextExpiresAt = parsed;
        updateData.planExpiresAt = parsed;
      }
      planOrStatusChanged = true;
    }

    if (extendDays !== undefined) {
      const days = Math.round(Number(extendDays));
      if (!Number.isFinite(days) || days < 1 || days > 3650) {
        return NextResponse.json(
          { error: 'Jumlah hari perpanjangan tidak valid (1-3650).' },
          { status: 400 }
        );
      }
      const baseDate =
        nextExpiresAt && nextExpiresAt > now ? nextExpiresAt : now;
      nextExpiresAt = new Date(baseDate.getTime() + days * 24 * 60 * 60 * 1000);
      updateData.planExpiresAt = nextExpiresAt;
      planOrStatusChanged = true;
    }

    if (billingNotes !== undefined) {
      updateData.billingNotes = billingNotes?.trim() || null;
    }

    if (overrideMonthlyClaims !== undefined) {
      if (overrideMonthlyClaims === null) {
        updateData.overrideMonthlyClaims = null;
      } else {
        const val = Math.round(Number(overrideMonthlyClaims));
        if (!Number.isFinite(val) || val < 0) {
          return NextResponse.json(
            { error: 'Override batas klaim bulanan tidak valid.' },
            { status: 400 }
          );
        }
        updateData.overrideMonthlyClaims = val;
      }
    }

    if (overrideMaxPromotions !== undefined) {
      if (overrideMaxPromotions === null) {
        updateData.overrideMaxPromotions = null;
      } else {
        const val = Math.round(Number(overrideMaxPromotions));
        if (!Number.isFinite(val) || val < 0) {
          return NextResponse.json(
            { error: 'Override batas promosi tidak valid.' },
            { status: 400 }
          );
        }
        updateData.overrideMaxPromotions = val;
      }
    }

    if (overrideMaxRewards !== undefined) {
      if (overrideMaxRewards === null) {
        updateData.overrideMaxRewards = null;
      } else {
        const val = Math.round(Number(overrideMaxRewards));
        if (!Number.isFinite(val) || val < 0) {
          return NextResponse.json(
            { error: 'Override batas reward tidak valid.' },
            { status: 400 }
          );
        }
        updateData.overrideMaxRewards = val;
      }
    }

    const resultingLimits = getEffectiveLimits(
      {
        plan: nextPlan,
        subscriptionStatus: nextStatus,
        planExpiresAt: nextExpiresAt,
        overrideMonthlyClaims:
          overrideMonthlyClaims !== undefined ? overrideMonthlyClaims : existing.overrideMonthlyClaims,
        overrideMaxPromotions:
          overrideMaxPromotions !== undefined ? overrideMaxPromotions : existing.overrideMaxPromotions,
        overrideMaxRewards:
          overrideMaxRewards !== undefined ? overrideMaxRewards : existing.overrideMaxRewards,
      },
      now
    );

    let generatedApiKey: string | null = null;
    if (apiKeyAction === 'regenerate') {
      if (!resultingLimits.allowPosApi) {
        return NextResponse.json(
          {
            error: 'POS API Key hanya dapat dibuat untuk merchant dengan paket Business aktif.',
          },
          { status: 403 }
        );
      }
      generatedApiKey = generatePosApiKey();
      updateData.apiKey = generatedApiKey;
    } else if (apiKeyAction === 'revoke') {
      updateData.apiKey = null;
    } else if (planChanged && !resultingLimits.allowPosApi && existing.apiKey) {
      updateData.apiKey = null;
    }

    const topupAmount =
      waCreditTopup !== undefined ? Math.round(Number(waCreditTopup)) : 0;
    if (waCreditTopup !== undefined && (!Number.isFinite(topupAmount) || topupAmount === 0)) {
      return NextResponse.json(
        { error: 'Jumlah top-up kredit WA harus berupa angka bukan 0.' },
        { status: 400 }
      );
    }

    await prisma.$transaction(async (tx) => {
      if (topupAmount !== 0) {
        const nextBonus = Math.max(0, existing.waBonusCredits + topupAmount);
        updateData.waBonusCredits = nextBonus;
      }

      const updated = await tx.merchant.update({
        where: { id },
        data: updateData,
        select: {
          waAllowanceRemaining: true,
          waBonusCredits: true,
        },
      });

      if (planChanged) {
        const includedWa = PLAN_LIMITS[nextPlan].includedWaMessages;
        if (includedWa > 0) {
          await tx.waCreditTransaction.create({
            data: {
              merchantId: id,
              type: 'PLAN_GRANT',
              amount: includedWa,
              balanceAfter: updated.waAllowanceRemaining + updated.waBonusCredits,
              reference: billingReference || `Plan changed to ${nextPlan}`,
            },
          });
        }
      }

      if (topupAmount !== 0) {
        await tx.waCreditTransaction.create({
          data: {
            merchantId: id,
            type: topupAmount > 0 ? 'TOPUP_PURCHASE' : 'ADMIN_ADJUSTMENT',
            amount: topupAmount,
            balanceAfter: updated.waAllowanceRemaining + updated.waBonusCredits,
            reference: billingReference || 'Admin WA credit adjustment',
          },
        });
      }

      if (planOrStatusChanged || (billingAmountIdr && billingAmountIdr > 0)) {
        await tx.subscriptionEvent.create({
          data: {
            merchantId: id,
            fromPlan: existing.plan,
            toPlan: nextPlan,
            status: nextStatus,
            amountIdr: Math.max(0, Math.round(Number(billingAmountIdr) || 0)),
            billingPeriod: billingPeriod?.trim() || null,
            reference: billingReference?.trim() || null,
            actor: 'SYSTEM_ADMIN',
          },
        });
      }
    });

    const overview = await getSystemAdminOverview();

    return NextResponse.json({
      success: true,
      generatedApiKey,
      overview,
    });
  } catch (error: unknown) {
    console.error('System admin merchant update error:', error);
    return NextResponse.json(
      { error: 'Gagal memperbarui merchant.' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authenticated = await isSystemAdminAuthenticated();
    if (!authenticated) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    const existing = await prisma.merchant.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: 'Merchant tidak ditemukan.' }, { status: 404 });
    }

    await prisma.merchant.delete({ where: { id } });

    const overview = await getSystemAdminOverview();
    return NextResponse.json({ success: true, overview });
  } catch (error: unknown) {
    console.error('System admin merchant delete error:', error);
    return NextResponse.json(
      { error: 'Gagal menghapus merchant.' },
      { status: 500 }
    );
  }
}
