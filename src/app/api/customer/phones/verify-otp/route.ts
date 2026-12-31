import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  getCustomerAccountOverview,
  getCustomerSession,
} from '@/lib/customer-auth';
import {
  buildPhoneBindNotificationMessage,
  formatPhoneForDisplay,
  normalizePhoneNumber,
  sendWhatsAppMessage,
} from '@/lib/fonnte';
import { verifyOtpCode } from '@/lib/otp';

export async function POST(req: NextRequest) {
  try {
    const session = await getCustomerSession();
    if (!session) {
      return NextResponse.json({ error: 'Silakan masuk terlebih dahulu.' }, { status: 401 });
    }

    const body = await req.json();
    const rawPhone = typeof body?.phone === 'string' ? body.phone : '';
    const rawLabel = typeof body?.label === 'string' ? body.label.trim() : '';
    const code = typeof body?.code === 'string' ? body.code : '';

    const normalizedPhone = normalizePhoneNumber(rawPhone);

    const verification = await verifyOtpCode({
      channel: 'WHATSAPP',
      target: normalizedPhone,
      purpose: 'BIND_PHONE',
      code,
      accountId: session.account.id,
    });

    if (!verification.valid) {
      return NextResponse.json(
        { error: verification.error || 'Kode verifikasi salah.' },
        { status: 400 }
      );
    }

    const existingLink = await prisma.customerPhoneLink.findUnique({
      where: { phone: normalizedPhone },
    });

    if (existingLink) {
      return NextResponse.json(
        { error: 'Nomor WhatsApp ini sudah terhubung ke akun.' },
        { status: 409 }
      );
    }

    const phoneLink = await prisma.customerPhoneLink.create({
      data: {
        accountId: session.account.id,
        phone: normalizedPhone,
        label: rawLabel || null,
        verifiedAt: new Date(),
      },
    });

    // Send confirmation message via Fonnte
    try {
      const existingCustomer = await prisma.customer.findUnique({
        where: { phone: normalizedPhone },
        select: { id: true },
      });
      const baseUrl = process.env.NEXT_PUBLIC_APP_URL || req.nextUrl.origin;
      await sendWhatsAppMessage({
        phone: normalizedPhone,
        customerId: existingCustomer?.id,
        message: buildPhoneBindNotificationMessage({
          displayPhone: formatPhoneForDisplay(normalizedPhone),
          email: session.account.email || 'Akun Member Poinku',
          label: phoneLink.label,
          accountUrl: `${baseUrl}/portal?mode=member`,
        }),
      });
    } catch (waErr) {
      console.error('Non-fatal WA binding notification error:', waErr);
    }

    const overview = await getCustomerAccountOverview(session.account.id);

    return NextResponse.json({
      success: true,
      overview,
    });
  } catch (error: unknown) {
    console.error('Verify bind phone OTP error:', error);
    return NextResponse.json(
      { error: 'Gagal memverifikasi nomor WhatsApp.' },
      { status: 500 }
    );
  }
}
