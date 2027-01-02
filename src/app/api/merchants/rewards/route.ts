import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { getMerchantSession, requireOwnerPrivilege } from '@/lib/merchant-auth';
import {
  countActiveRewards,
  getEffectiveLimits,
  planLimitErrorResponse,
} from '@/lib/plans';

export async function POST(req: NextRequest) {
  try {
    const session = await getMerchantSession(req);
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const {
      merchantId,
      pointSystemId,
      title,
      description,
      imageUrl,
      pointsCost,
      quota,
      voucherValidityDays = 30,
      startAt,
      endAt,
    } = body;

    if (!merchantId || !title || !pointsCost || !startAt || !endAt) {
      return NextResponse.json(
        { error: 'Data reward belum lengkap' },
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
    if (limits.maxActiveRewards !== null) {
      const activeRewards = await countActiveRewards(merchantId);
      if (activeRewards >= limits.maxActiveRewards) {
        return planLimitErrorResponse({
          code: 'PLAN_LIMIT_REACHED',
          message: `Batas reward aktif tercapai (${activeRewards}/${limits.maxActiveRewards}) untuk paket ${limits.label}.`,
          upgradeTo: limits.effectivePlan === 'STARTER' ? 'GROWTH' : 'BUSINESS',
          current: activeRewards,
          limit: limits.maxActiveRewards,
        });
      }
    }

    const reward = await prisma.reward.create({
      data: {
        merchantId,
        pointSystemId: pointSystemId || null,
        title,
        description,
        imageUrl,
        pointsCost: Number(pointsCost),
        quota: quota ? Number(quota) : null,
        voucherValidityDays: Number(voucherValidityDays),
        startAt: new Date(startAt),
        endAt: new Date(endAt),
        isActive: true,
      },
    });

    return NextResponse.json({ success: true, reward });
  } catch (error: unknown) {
    console.error('Error creating reward:', error);
    return NextResponse.json({ error: 'Gagal membuat reward' }, { status: 500 });
  }
}
