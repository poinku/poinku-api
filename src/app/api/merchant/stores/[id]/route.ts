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
    const membership = await prisma.merchantMember.findUnique({
      where: {
        accountId_merchantId: {
          accountId: session.account.id,
          merchantId: id,
        },
      },
    });

    if (!membership) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const body = await req.json();
    const data: { bannerUrl?: string | null; logoUrl?: string | null } = {};

    if ('bannerUrl' in body) {
      data.bannerUrl =
        typeof body.bannerUrl === 'string' && body.bannerUrl.trim().length > 0
          ? body.bannerUrl.trim()
          : null;
    }
    if ('logoUrl' in body) {
      data.logoUrl =
        typeof body.logoUrl === 'string' && body.logoUrl.trim().length > 0
          ? body.logoUrl.trim()
          : null;
    }

    const updated = await prisma.merchant.update({
      where: { id },
      data,
      select: { id: true, name: true, bannerUrl: true, logoUrl: true },
    });

    return NextResponse.json({ success: true, store: updated });
  } catch (error: unknown) {
    console.error('Update store banner error:', error);
    return NextResponse.json(
      { error: 'Failed to update store banner.' },
      { status: 500 }
    );
  }
}
