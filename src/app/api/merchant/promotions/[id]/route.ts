import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  getMerchantAccountStores,
  getMerchantSession,
  requireOwnerPrivilege,
} from '@/lib/merchant-auth';

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getMerchantSession(req);
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    const promotion = await prisma.promotion.findUnique({
      where: { id },
      select: {
        id: true,
        merchantId: true,
        currency: true,
        startAt: true,
        endAt: true,
        voucherValidityType: true,
      },
    });

    if (!promotion) {
      return NextResponse.json({ error: 'Promotion not found.' }, { status: 404 });
    }

    const guard = await requireOwnerPrivilege(req, session, promotion.merchantId);
    if (!guard.ok) {
      return NextResponse.json({ error: guard.error }, { status: guard.status });
    }

    const body = await req.json();

    // Promotion currency (STAMP vs POIN) is immutable once created
    if ('currency' in body && body.currency !== promotion.currency) {
      return NextResponse.json(
        { error: 'Promotion currency (Stamp or Poin) cannot be changed after creation.' },
        { status: 400 }
      );
    }

    const data: {
      title?: string;
      description?: string | null;
      bannerUrl?: string | null;
      startAt?: Date;
      endAt?: Date;
      voucherValidityType?: 'PROMOTION_PERIOD' | 'DAYS_AFTER_AWARD' | 'FIXED_DATE';
      voucherValidityDays?: number;
      voucherExpiresAt?: Date | null;
      isActive?: boolean;
    } = {};

    if ('title' in body) {
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      if (!title) {
        return NextResponse.json(
          { error: 'Promotion title cannot be empty.' },
          { status: 400 }
        );
      }
      data.title = title;
    }

    if ('description' in body) {
      data.description =
        typeof body.description === 'string' && body.description.trim().length > 0
          ? body.description.trim()
          : null;
    }

    if ('bannerUrl' in body) {
      data.bannerUrl =
        typeof body.bannerUrl === 'string' && body.bannerUrl.trim().length > 0
          ? body.bannerUrl.trim()
          : null;
    }

    if ('startAt' in body && body.startAt) {
      const d = new Date(body.startAt);
      if (Number.isNaN(d.getTime())) {
        return NextResponse.json({ error: 'Invalid start date.' }, { status: 400 });
      }
      data.startAt = d;
    }

    if ('endAt' in body && body.endAt) {
      const d = new Date(body.endAt);
      if (Number.isNaN(d.getTime())) {
        return NextResponse.json({ error: 'Invalid end date.' }, { status: 400 });
      }
      data.endAt = d;
    }

    const effectiveStart = data.startAt ?? promotion.startAt;
    const effectiveEnd = data.endAt ?? promotion.endAt;
    if (effectiveEnd <= effectiveStart) {
      return NextResponse.json(
        { error: 'End date must be after start date.' },
        { status: 400 }
      );
    }

    if ('voucherValidityType' in body) {
      const allowed = ['PROMOTION_PERIOD', 'DAYS_AFTER_AWARD', 'FIXED_DATE'];
      if (!allowed.includes(body.voucherValidityType)) {
        return NextResponse.json(
          { error: 'Invalid voucher validity type.' },
          { status: 400 }
        );
      }
      data.voucherValidityType = body.voucherValidityType;
    }

    if ('voucherValidityDays' in body) {
      const days = Number(body.voucherValidityDays);
      if (!Number.isFinite(days) || days < 0) {
        return NextResponse.json(
          { error: 'Voucher validity days must be 0 or greater.' },
          { status: 400 }
        );
      }
      data.voucherValidityDays = Math.floor(days);
    }

    if ('voucherExpiresAt' in body) {
      if (body.voucherExpiresAt) {
        const d = new Date(body.voucherExpiresAt);
        if (Number.isNaN(d.getTime())) {
          return NextResponse.json(
            { error: 'Invalid voucher expiry date.' },
            { status: 400 }
          );
        }
        data.voucherExpiresAt = d;
      } else {
        data.voucherExpiresAt = null;
      }
    }

    const effectiveValidityType =
      data.voucherValidityType ?? promotion.voucherValidityType;
    if (effectiveValidityType === 'FIXED_DATE' && 'voucherValidityType' in body && !data.voucherExpiresAt) {
      return NextResponse.json(
        { error: 'Please select a fixed expiry date for vouchers.' },
        { status: 400 }
      );
    }

    if (typeof body?.isActive === 'boolean') {
      data.isActive = body.isActive;
    }

    const updated = await prisma.$transaction(async (tx) => {
      const p = await tx.promotion.update({
        where: { id },
        data,
        select: {
          id: true,
          title: true,
          description: true,
          bannerUrl: true,
          currency: true,
          startAt: true,
          endAt: true,
          voucherValidityType: true,
          voucherValidityDays: true,
          voucherExpiresAt: true,
          isActive: true,
        },
      });

      // Keep child vouchers in sync with the promotion's date & validity configuration
      const rewardSync: {
        startAt?: Date;
        endAt?: Date;
        voucherValidityDays?: number;
      } = {};
      if (data.startAt !== undefined) rewardSync.startAt = data.startAt;
      if (data.endAt !== undefined) rewardSync.endAt = data.endAt;
      if (data.voucherValidityDays !== undefined) {
        rewardSync.voucherValidityDays = data.voucherValidityDays;
      }
      if (Object.keys(rewardSync).length > 0) {
        await tx.reward.updateMany({
          where: { promotionId: id },
          data: rewardSync,
        });
      }

      return p;
    });

    const stores = await getMerchantAccountStores(session.account.id);
    return NextResponse.json({ success: true, promotion: updated, stores });
  } catch (error: unknown) {
    console.error('Update promotion error:', error);
    return NextResponse.json(
      { error: 'Failed to update promotion.' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getMerchantSession(req);
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    const promotion = await prisma.promotion.findUnique({
      where: { id },
      select: { id: true, merchantId: true },
    });

    if (!promotion) {
      return NextResponse.json({ error: 'Promotion not found.' }, { status: 404 });
    }

    const guard = await requireOwnerPrivilege(req, session, promotion.merchantId);
    if (!guard.ok) {
      return NextResponse.json({ error: guard.error }, { status: guard.status });
    }

    await prisma.promotion.delete({ where: { id } });

    const stores = await getMerchantAccountStores(session.account.id);
    return NextResponse.json({ success: true, stores });
  } catch (error: unknown) {
    console.error('Delete promotion error:', error);
    return NextResponse.json(
      { error: 'Failed to delete promotion.' },
      { status: 500 }
    );
  }
}
