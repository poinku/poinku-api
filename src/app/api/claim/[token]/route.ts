import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  normalizePhoneNumber,
  sendWhatsAppMessage,
  buildClaimNotificationMessage,
} from '@/lib/fonnte';
import { getCustomerSession, isValidEmail, normalizeEmail } from '@/lib/customer-auth';
import { sendEmailMessage } from '@/lib/email';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await params;

    const claimToken = await prisma.claimToken.findUnique({
      where: { token },
      include: {
        merchant: {
          select: {
            id: true,
            name: true,
            slug: true,
            logoUrl: true,
            primaryColor: true,
            description: true,
          },
        },
        pointSystem: {
          select: {
            id: true,
            name: true,
            description: true,
            icon: true,
            pointValidityDays: true,
          },
        },
      },
    });

    if (!claimToken) {
      return NextResponse.json(
        { error: 'Token stempel tidak ditemukan atau sudah tidak valid.' },
        { status: 404 }
      );
    }

    const isExpired = new Date() > claimToken.expiresAt;
    const currentStatus =
      claimToken.status === 'PENDING' && isExpired ? 'EXPIRED' : claimToken.status;

    // Fetch active rewards for preview
    const rewards = await prisma.reward.findMany({
      where: {
        merchantId: claimToken.merchantId,
        isActive: true,
        endAt: { gte: new Date() },
      },
      orderBy: { pointsCost: 'asc' },
      take: 3,
    });

    return NextResponse.json({
      success: true,
      token: claimToken.token,
      points: claimToken.points,
      billReference: claimToken.billReference,
      status: currentStatus,
      claimedByPhone: claimToken.claimedByPhone,
      claimedByEmail: claimToken.claimedByEmail,
      expiresAt: claimToken.expiresAt,
      merchant: claimToken.merchant,
      pointSystem: claimToken.pointSystem,
      rewards,
    });
  } catch (error: unknown) {
    console.error('Error fetching claim token:', error);
    return NextResponse.json({ error: 'Gagal memuat info stempel' }, { status: 500 });
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await params;
    const body = await req.json().catch(() => ({}));
    let { phone, email, name } = body;

    // Support auto-claim from signed-in Poinku Customer app (Bearer token or cookie)
    if (
      !(typeof phone === 'string' && phone.trim().length > 0) &&
      !(typeof email === 'string' && email.trim().length > 0)
    ) {
      const session = await getCustomerSession(req);
      if (session?.account) {
        const primaryPhone = session.account.phoneLinks[0]?.phone;
        if (primaryPhone) {
          phone = primaryPhone;
        } else if (session.account.email) {
          email = session.account.email;
        }
        if (!name && session.account.name) {
          name = session.account.name;
        }
      }
    }

    const hasPhone = typeof phone === 'string' && phone.trim().length > 0;
    const hasEmail = typeof email === 'string' && email.trim().length > 0;

    if (!hasPhone && !hasEmail) {
      return NextResponse.json(
        { error: 'Masukkan nomor WhatsApp atau alamat email untuk klaim stempel.' },
        { status: 400 }
      );
    }

    let normalizedPhone: string | null = null;
    let normalizedEmail: string | null = null;

    if (hasPhone) {
      const digitsOnly = phone.replace(/[^0-9]/g, '');
      if (digitsOnly.length < 8) {
        return NextResponse.json(
          { error: 'Nomor WhatsApp wajib diisi dengan benar (min. 8 digit).' },
          { status: 400 }
        );
      }
      normalizedPhone = normalizePhoneNumber(phone);
    } else if (hasEmail) {
      const candidate = normalizeEmail(email);
      if (!isValidEmail(candidate)) {
        return NextResponse.json(
          { error: 'Format alamat email tidak valid.' },
          { status: 400 }
        );
      }
      normalizedEmail = candidate;
    }

    // Retrieve token
    const claimToken = await prisma.claimToken.findUnique({
      where: { token },
      include: {
        merchant: true,
        pointSystem: true,
      },
    });

    if (!claimToken) {
      return NextResponse.json(
        { error: 'Token stempel tidak ditemukan.' },
        { status: 404 }
      );
    }

    if (claimToken.status === 'CLAIMED') {
      return NextResponse.json(
        {
          error: `Stempel ini sudah diklaim sebelumnya oleh ${claimToken.claimedByPhone || claimToken.claimedByEmail || 'member lain'}.`,
          alreadyClaimed: true,
        },
        { status: 409 }
      );
    }

    if (new Date() > claimToken.expiresAt || claimToken.status === 'EXPIRED') {
      return NextResponse.json(
        { error: 'Maaf, masa berlaku QR stempel ini telah kedaluwarsa.' },
        { status: 410 }
      );
    }

    // Calculate point expiration based on PointSystem configuration
    let batchExpiresAt: Date | null = null;
    if (claimToken.pointSystem.pointValidityDays > 0) {
      batchExpiresAt = new Date(
        Date.now() + claimToken.pointSystem.pointValidityDays * 24 * 60 * 60 * 1000
      );
    }

    // Process claim in a database transaction
    const claimResult = await prisma.$transaction(async (tx) => {
      // 1. Find or create customer (by phone or email)
      const customer = normalizedPhone
        ? await tx.customer.upsert({
            where: { phone: normalizedPhone },
            update: {
              name: name ? name.trim() : undefined,
            },
            create: {
              phone: normalizedPhone,
              name: name ? name.trim() : null,
            },
          })
        : await tx.customer.upsert({
            where: { email: normalizedEmail! },
            update: {
              name: name ? name.trim() : undefined,
            },
            create: {
              email: normalizedEmail!,
              name: name ? name.trim() : null,
            },
          });

      // 2. Find or create customer wallet for this merchant
      let wallet = await tx.customerWallet.findUnique({
        where: {
          customerId_merchantId: {
            customerId: customer.id,
            merchantId: claimToken.merchantId,
          },
        },
      });

      if (!wallet) {
        wallet = await tx.customerWallet.create({
          data: {
            customerId: customer.id,
            merchantId: claimToken.merchantId,
            totalPoints: 0,
            lifetimePoints: 0,
          },
        });
      }

      // 3. Mark claim token as claimed
      await tx.claimToken.update({
        where: { id: claimToken.id },
        data: {
          status: 'CLAIMED',
          claimedByPhone: normalizedPhone,
          claimedByEmail: normalizedEmail,
          claimedAt: new Date(),
        },
      });

      // 4. Create Point Batch for FIFO expiration tracking
      await tx.pointBatch.create({
        data: {
          walletId: wallet.id,
          customerId: customer.id,
          merchantId: claimToken.merchantId,
          pointsEarned: claimToken.points,
          pointsRemaining: claimToken.points,
          expiresAt: batchExpiresAt,
          claimTokenId: claimToken.id,
          notes: `Klaim via QR [${claimToken.pointSystem.name}]${claimToken.billReference ? ` #${claimToken.billReference}` : ''}`,
        },
      });

      // 5. Update wallet balance
      const updatedWallet = await tx.customerWallet.update({
        where: { id: wallet.id },
        data: {
          totalPoints: { increment: claimToken.points },
          lifetimePoints: { increment: claimToken.points },
        },
      });

      return { customer, wallet: updatedWallet };
    });

    // Fetch active rewards for the merchant to inform customer
    const activeRewards = await prisma.reward.findMany({
      where: {
        merchantId: claimToken.merchantId,
        isActive: true,
        endAt: { gte: new Date() },
      },
      orderBy: { pointsCost: 'asc' },
    });

    // Build wallet URL for customer
    const baseUrl =
      process.env.NEXT_PUBLIC_APP_URL || `${req.nextUrl.protocol}//${req.nextUrl.host}`;
    const walletUrl = normalizedPhone
      ? `${baseUrl}/wallet/${claimToken.merchant.slug}?phone=${encodeURIComponent(normalizedPhone)}`
      : `${baseUrl}/wallet/${claimToken.merchant.slug}?email=${encodeURIComponent(normalizedEmail!)}`;

    // Format expiration note
    let expiryNote = '';
    if (claimToken.pointSystem.pointValidityDays > 0 && batchExpiresAt) {
      const formattedDate = batchExpiresAt.toLocaleDateString('id-ID', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      });
      expiryNote = `Stempel ini berlaku hingga ${formattedDate} (${claimToken.pointSystem.pointValidityDays} hari).`;
    }

    if (normalizedPhone) {
      // Build WhatsApp message
      const waMessage = buildClaimNotificationMessage({
        merchantName: claimToken.merchant.name,
        pointsEarned: claimToken.points,
        pointSystemName: claimToken.pointSystem.name,
        totalBalance: claimResult.wallet.totalPoints,
        availableRewards: activeRewards.map((r) => ({
          title: r.title,
          pointsCost: r.pointsCost,
        })),
        walletUrl,
        expirationNote: expiryNote,
      });

      // Send WhatsApp notification via Fonnte asynchronously
      sendWhatsAppMessage({
        phone: normalizedPhone,
        message: waMessage,
        merchantId: claimToken.merchantId,
        customerId: claimResult.customer.id,
        customToken: claimToken.merchant.fonnteToken,
      }).catch((err) => {
        console.error('Async WhatsApp send failed:', err);
      });
    } else if (normalizedEmail) {
      sendEmailMessage({
        to: normalizedEmail,
        subject: `Selamat! +${claimToken.points} Poin dari ${claimToken.merchant.name}`,
        text:
          `Halo!\n\n` +
          `Kamu baru saja mendapatkan +${claimToken.points} (${claimToken.pointSystem.name}) di ${claimToken.merchant.name}.\n` +
          `Total saldo kamu saat ini: ${claimResult.wallet.totalPoints} poin.\n` +
          (expiryNote ? `${expiryNote}\n` : '') +
          `\nLihat kartu loyalitas kamu: ${walletUrl}\n`,
      }).catch((err) => {
        console.error('Async email send failed:', err);
      });
    }

    return NextResponse.json({
      success: true,
      message: 'Stempel berhasil diklaim!',
      pointsEarned: claimToken.points,
      newTotalBalance: claimResult.wallet.totalPoints,
      walletUrl,
      phone: normalizedPhone,
      email: normalizedEmail,
      merchant: {
        name: claimToken.merchant.name,
        slug: claimToken.merchant.slug,
        logoUrl: claimToken.merchant.logoUrl,
        primaryColor: claimToken.merchant.primaryColor,
      },
      availableRewards: activeRewards,
    });
  } catch (error: unknown) {
    console.error('Error processing claim:', error);
    return NextResponse.json({ error: 'Gagal memproses klaim stempel' }, { status: 500 });
  }
}
