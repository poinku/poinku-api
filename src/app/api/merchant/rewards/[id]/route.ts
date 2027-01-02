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
    const reward = await prisma.reward.findUnique({
      where: { id },
      select: { id: true, merchantId: true, promotionId: true },
    });

    if (!reward) {
      return NextResponse.json({ error: 'Voucher not found.' }, { status: 404 });
    }

    const guard = await requireOwnerPrivilege(req, session, reward.merchantId);
    if (!guard.ok) {
      return NextResponse.json({ error: guard.error }, { status: guard.status });
    }

    const body = await req.json();

    if ('promotionId' in body && body.promotionId !== reward.promotionId) {
      return NextResponse.json(
        { error: 'A voucher cannot be detached from or moved between promotions.' },
        { status: 400 }
      );
    }

    const data: {
      title?: string;
      description?: string | null;
      imageUrl?: string | null;
      pointsCost?: number;
      voucherValidityDays?: number;
      isActive?: boolean;
    } = {};

    if ('title' in body) {
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      if (!title) {
        return NextResponse.json(
          { error: 'Voucher title cannot be empty.' },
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
    if ('imageUrl' in body) {
      data.imageUrl =
        typeof body.imageUrl === 'string' && body.imageUrl.trim().length > 0
          ? body.imageUrl.trim()
          : null;
    }
    if ('pointsCost' in body) {
      const cost = Number(body.pointsCost);
      if (!Number.isFinite(cost) || cost < 1) {
        return NextResponse.json(
          { error: 'Required stamps/poin must be at least 1.' },
          { status: 400 }
        );
      }
      data.pointsCost = Math.floor(cost);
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
    if (typeof body?.isActive === 'boolean') {
      data.isActive = body.isActive;
    }

    const updated = await prisma.reward.update({
      where: { id },
      data,
      select: {
        id: true,
        promotionId: true,
        title: true,
        description: true,
        imageUrl: true,
        pointsCost: true,
        voucherValidityDays: true,
        isActive: true,
      },
    });

    const stores = await getMerchantAccountStores(session.account.id);
    return NextResponse.json({ success: true, reward: updated, stores });
  } catch (error: unknown) {
    console.error('Update voucher error:', error);
    return NextResponse.json(
      { error: 'Failed to update voucher.' },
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
    const reward = await prisma.reward.findUnique({
      where: { id },
      select: { id: true, merchantId: true },
    });

    if (!reward) {
      return NextResponse.json({ error: 'Voucher not found.' }, { status: 404 });
    }

    const guard = await requireOwnerPrivilege(req, session, reward.merchantId);
    if (!guard.ok) {
      return NextResponse.json({ error: guard.error }, { status: guard.status });
    }

    await prisma.reward.delete({ where: { id } });

    const stores = await getMerchantAccountStores(session.account.id);
    return NextResponse.json({ success: true, stores });
  } catch (error: unknown) {
    console.error('Delete voucher error:', error);
    return NextResponse.json(
      { error: 'Failed to delete voucher.' },
      { status: 500 }
    );
  }
}
