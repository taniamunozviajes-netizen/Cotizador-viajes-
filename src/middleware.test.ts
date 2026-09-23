import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware, config } from './middleware';

describe('src/middleware.ts - API Authentication', () => {
  const originalEnv = process.env.API_SECRET_KEY;
  const TEST_SECRET = 'super-secret-test-key-123';

  beforeEach(() => {
    delete process.env.API_SECRET_KEY;
  });

  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env.API_SECRET_KEY = originalEnv;
    } else {
      delete process.env.API_SECRET_KEY;
    }
  });

  describe('Configuración de rutas (matcher)', () => {
    it('debe definir matcher para interceptar /api/:path*', () => {
      expect(config.matcher).toEqual(['/api/:path*']);
    });
  });

  describe('Rutas públicas y no-API', () => {
    it('permite solicitudes a rutas fuera de /api (ej. /cotizaciones) incluso con API_SECRET_KEY configurada', async () => {
      process.env.API_SECRET_KEY = TEST_SECRET;
      const req = new NextRequest('http://localhost:3000/cotizaciones');
      const res = middleware(req);

      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-next')).toBe('1');
    });

    it('permite solicitudes a la raíz (/) sin autenticación', async () => {
      process.env.API_SECRET_KEY = TEST_SECRET;
      const req = new NextRequest('http://localhost:3000/');
      const res = middleware(req);

      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-next')).toBe('1');
    });

    it('permite solicitudes a /api/health sin autenticación incluso con API_SECRET_KEY configurada', async () => {
      process.env.API_SECRET_KEY = TEST_SECRET;
      const req = new NextRequest('http://localhost:3000/api/health');
      const res = middleware(req);

      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-next')).toBe('1');
    });

    it('permite subrutas de /api/health (ej. /api/health/ping)', async () => {
      process.env.API_SECRET_KEY = TEST_SECRET;
      const req = new NextRequest('http://localhost:3000/api/health/ping');
      const res = middleware(req);

      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-next')).toBe('1');
    });

    it('permite endpoints de ping y status (/api/ping y /api/status)', async () => {
      process.env.API_SECRET_KEY = TEST_SECRET;
      const reqPing = new NextRequest('http://localhost:3000/api/ping');
      const resPing = middleware(reqPing);
      expect(resPing.status).toBe(200);
      expect(resPing.headers.get('x-middleware-next')).toBe('1');

      const reqStatus = new NextRequest('http://localhost:3000/api/status');
      const resStatus = middleware(reqStatus);
      expect(resStatus.status).toBe(200);
      expect(resStatus.headers.get('x-middleware-next')).toBe('1');
    });
  });

  describe('Acceso en desarrollo (sin API_SECRET_KEY configurada)', () => {
    it('permite acceso a /api/** sin auth cuando API_SECRET_KEY es undefined', async () => {
      delete process.env.API_SECRET_KEY;
      const req = new NextRequest('http://localhost:3000/api/flights');
      const res = middleware(req);

      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-next')).toBe('1');
    });

    it('permite acceso a /api/** sin auth cuando API_SECRET_KEY está vacía ("")', async () => {
      process.env.API_SECRET_KEY = '';
      const req = new NextRequest('http://localhost:3000/api/quote/research');
      const res = middleware(req);

      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-next')).toBe('1');
    });

    it('permite acceso a /api/** sin auth cuando API_SECRET_KEY sólo tiene espacios ("   ")', async () => {
      process.env.API_SECRET_KEY = '   ';
      const req = new NextRequest('http://localhost:3000/api/hotels');
      const res = middleware(req);

      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-next')).toBe('1');
    });
  });

  describe('Autenticación con API_SECRET_KEY configurada', () => {
    beforeEach(() => {
      process.env.API_SECRET_KEY = TEST_SECRET;
    });

    it('rechaza solicitud a /api/** sin headers de autenticación con 401 Unauthorized', async () => {
      const req = new NextRequest('http://localhost:3000/api/flights');
      const res = middleware(req);

      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data).toEqual({ error: 'Unauthorized' });
    });

    it('rechaza solicitud con x-api-key inválida con 401 Unauthorized', async () => {
      const req = new NextRequest('http://localhost:3000/api/flights', {
        headers: {
          'x-api-key': 'clave-incorrecta',
        },
      });
      const res = middleware(req);

      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data).toEqual({ error: 'Unauthorized' });
    });

    it('rechaza solicitud con Authorization: Bearer token inválido con 401 Unauthorized', async () => {
      const req = new NextRequest('http://localhost:3000/api/flights', {
        headers: {
          authorization: 'Bearer clave-incorrecta',
        },
      });
      const res = middleware(req);

      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data).toEqual({ error: 'Unauthorized' });
    });

    it('rechaza esquemas de Authorization distintos a Bearer (ej. Basic) con 401', async () => {
      const req = new NextRequest('http://localhost:3000/api/flights', {
        headers: {
          authorization: `Basic ${TEST_SECRET}`,
        },
      });
      const res = middleware(req);

      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data).toEqual({ error: 'Unauthorized' });
    });

    it('permite solicitud con x-api-key válida', async () => {
      const req = new NextRequest('http://localhost:3000/api/flights', {
        headers: {
          'x-api-key': TEST_SECRET,
        },
      });
      const res = middleware(req);

      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-next')).toBe('1');
    });

    it('permite solicitud con Authorization: Bearer <key> válida', async () => {
      const req = new NextRequest('http://localhost:3000/api/quote/research', {
        headers: {
          authorization: `Bearer ${TEST_SECRET}`,
        },
      });
      const res = middleware(req);

      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-next')).toBe('1');
    });

    it('permite solicitud con Authorization: bearer case-insensitive', async () => {
      const req = new NextRequest('http://localhost:3000/api/quote/research', {
        headers: {
          authorization: `bearer ${TEST_SECRET}`,
        },
      });
      const res = middleware(req);

      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-next')).toBe('1');
    });

    it('permite solicitud cuando x-api-key o Bearer tienen espacios adicionales alrededor', async () => {
      const req = new NextRequest('http://localhost:3000/api/hotels', {
        headers: {
          'x-api-key': `   ${TEST_SECRET}   `,
        },
      });
      const res = middleware(req);

      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-next')).toBe('1');
    });
  });
});
