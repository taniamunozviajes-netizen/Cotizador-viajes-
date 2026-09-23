import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

/**
 * Determina si la ruta solicitada es pública (rutas fuera de /api o endpoints de health/ping/status).
 */
function isPublicRoute(pathname: string): boolean {
  // Solicitudes fuera de /api se permiten directamente
  if (!pathname.startsWith('/api')) {
    return true;
  }

  // Endpoints públicos de salud y monitoreo
  if (
    pathname === '/api/health' ||
    pathname.startsWith('/api/health/') ||
    pathname === '/api/ping' ||
    pathname.startsWith('/api/ping/') ||
    pathname === '/api/status' ||
    pathname.startsWith('/api/status/')
  ) {
    return true;
  }

  return false;
}

/**
 * Extrae las claves provistas en los headers:
 * - x-api-key: <key>
 * - Authorization: Bearer <key>
 */
function extractProvidedKeys(request: NextRequest): string[] {
  const keys: string[] = [];

  const xApiKey = request.headers.get('x-api-key');
  if (xApiKey && xApiKey.trim()) {
    keys.push(xApiKey.trim());
  }

  const authHeader = request.headers.get('authorization');
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match && match[1].trim()) {
      keys.push(match[1].trim());
    }
  }

  return keys;
}

export function middleware(request: NextRequest) {
  const pathname = request.nextUrl?.pathname ?? new URL(request.url).pathname;

  // 1. Si no es /api o es /api/health (o similar), permitir acceso
  if (isPublicRoute(pathname)) {
    return NextResponse.next();
  }

  // 2. Si process.env.API_SECRET_KEY no está seteada (vacía o undefined), permitir acceso en desarrollo
  const secretKey = process.env.API_SECRET_KEY?.trim();
  if (!secretKey) {
    return NextResponse.next();
  }

  // 3. Verificar si el header x-api-key o Authorization: Bearer coincide con process.env.API_SECRET_KEY
  const providedKeys = extractProvidedKeys(request);
  const isAuthenticated = providedKeys.some((key) => key === secretKey);

  // 4. Si la key falta o no coincide, retornar 401 Unauthorized
  if (!isAuthenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/api/:path*'],
};
