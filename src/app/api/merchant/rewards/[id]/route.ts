import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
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
      select: { id: true, merchantId: true },
    });

    if (!reward) {
      return NextResponse.json({ error: 'Reward not found.' }, { status: 404 });
    }

    const guard = await requireOwnerPrivilege(req, session, reward.merchantId);
    if (!guard.ok) {
      return NextResponse.json({ error: guard.error }, { status: guard.status });
    }

    const body = await req.json();
    const imageUrl =
      typeof body?.imageUrl === 'string' && body.imageUrl.trim().length > 0
        ? body.imageUrl.trim()
        : null;

    const updated = await prisma.reward.update({
      where: { id },
      data: { imageUrl },
      select: { id: true, title: true, imageUrl: true },
    });

    return NextResponse.json({ success: true, reward: updated });
  } catch (error: unknown) {
    console.error('Update reward image error:', error);
    return NextResponse.json(
      { error: 'Failed to update reward image.' },
      { status: 500 }
    );
  }
}
