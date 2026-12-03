import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  let dbStatus = 'connected';
  let statusCode = 200;

  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch (error) {
    console.error('[HealthCheck] Database connection failed:', error);
    dbStatus = 'disconnected';
    statusCode = 503;
  }

  return NextResponse.json(
    {
      status: statusCode === 200 ? 'ok' : 'error',
      instance: process.env.INSTANCE_NAME || process.env.INSTANCE_ID || 'local',
      database: dbStatus,
      timestamp: new Date().toISOString(),
    },
    { status: statusCode }
  );
}
