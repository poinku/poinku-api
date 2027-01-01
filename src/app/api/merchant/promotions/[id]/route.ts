import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { getMerchantSession } from '@/lib/merchant-auth';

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
      select: { id: true, merchantId: true },
    });

    if (!promotion) {
      return NextResponse.json({ error: 'Promotion not found.' }, { status: 404 });
    }

    const membership = await prisma.merchantMember.findUnique({
      where: {
        accountId_merchantId: {
          accountId: session.account.id,
          merchantId: promotion.merchantId,
        },
      },
    });

    if (!membership) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const body = await req.json();
    const bannerUrl =
      typeof body?.bannerUrl === 'string' && body.bannerUrl.trim().length > 0
        ? body.bannerUrl.trim()
        : null;

    const updated = await prisma.promotion.update({
      where: { id },
      data: { bannerUrl },
      select: { id: true, title: true, bannerUrl: true },
    });

    return NextResponse.json({ success: true, promotion: updated });
  } catch (error: unknown) {
    console.error('Update promotion banner error:', error);
    return NextResponse.json(
      { error: 'Failed to update promotion banner.' },
      { status: 500 }
    );
  }
}
