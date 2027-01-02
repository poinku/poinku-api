import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { getMerchantSession, requireOwnerPrivilege } from '@/lib/merchant-auth';
import { getEffectiveLimits, planLimitErrorResponse } from '@/lib/plans';

export async function POST(req: NextRequest) {
  try {
    const session = await getMerchantSession(req);
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const {
      merchantId,
      promotionId,
      name,
      description,
      icon = 'star',
      ruleType = 'FIXED',
      pointsPerUnit = 1,
      amountPerPoint = 10000,
      minSpendAmount = 0,
      maxPointsPerTx = 10,
      pointValidityDays = 90,
      startAt,
      endAt,
    } = body;

    if (!merchantId || !name || !startAt || !endAt) {
      return NextResponse.json(
        { error: 'merchantId, name, startAt, dan endAt wajib diisi' },
        { status: 400 }
      );
    }

    const guard = await requireOwnerPrivilege(req, session, merchantId);
    if (!guard.ok) {
      return NextResponse.json({ error: guard.error }, { status: guard.status });
    }

    const merchant = await prisma.merchant.findUnique({
      where: { id: merchantId },
      select: {
        plan: true,
        subscriptionStatus: true,
        planExpiresAt: true,
        overrideMonthlyClaims: true,
        overrideMaxPromotions: true,
        overrideMaxRewards: true,
      },
    });
    if (!merchant) {
      return NextResponse.json({ error: 'Merchant tidak ditemukan' }, { status: 404 });
    }

    const limits = getEffectiveLimits(merchant);
    if (ruleType === 'AMOUNT_RATIO' && !limits.allowAmountRatioPoin) {
      return planLimitErrorResponse({
        code: 'POIN_PLAN_REQUIRED',
        message: 'Sistem poin berbasis nominal (AMOUNT_RATIO) memerlukan paket Growth atau lebih tinggi.',
        upgradeTo: 'GROWTH',
      });
    }

    const pointSystem = await prisma.pointSystem.create({
      data: {
        merchantId,
        promotionId: promotionId || null,
        name,
        description,
        icon,
        ruleType,
        pointsPerUnit: Number(pointsPerUnit),
        amountPerPoint: Number(amountPerPoint),
        minSpendAmount: Number(minSpendAmount),
        maxPointsPerTx: Number(maxPointsPerTx),
        pointValidityDays: Number(pointValidityDays),
        startAt: new Date(startAt),
        endAt: new Date(endAt),
        isActive: true,
      },
    });

    return NextResponse.json({ success: true, pointSystem });
  } catch (error: unknown) {
    console.error('Error creating point system:', error);
    return NextResponse.json(
      { error: 'Gagal membuat sistem poin' },
      { status: 500 }
    );
  }
}
