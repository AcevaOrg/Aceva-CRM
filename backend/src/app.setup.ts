import { INestApplication } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import { requestContextMiddleware } from './common/request-context';
import { ENV } from './config/config.module';
import { apiDocsOn, type Env } from './config/env';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { RealtimeAdapter } from './comms/realtime/realtime.adapter';
import { MetricsService } from './monitoring/metrics.service';
import { requestTiming } from './monitoring/request-timing';

/** The interactive API documentation (outside the /api/v1 prefix). Not served in production unless API_DOCS=on. */
export const API_DOCS_PATH = 'api/docs';

/** A JSON API needs nothing from a browser: no scripts, styles, images, frames, forms or base address. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
/** The documentation page: its own script and style files only (its inline style block needs 'unsafe-inline'). */
export const DOCS_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

/**
 * Security headers on every answer, without an extra package. Set before the route runs, so a route that sends its own
 * (the invoice and payslip HTML documents set their own Content-Security-Policy; the profile photo its own
 * Cache-Control) replaces them. Downloads are attachments, which a Content-Security-Policy does not affect.
 *  - HSTS in production only (a developer computer serves plain http);
 *  - nosniff, no framing (DENY and frame-ancestors 'none'), no Referer;
 *  - the strict policy above, or the documentation page's own while it is served;
 *  - Cache-Control: no-store for everything under /api/v1 (answers carry personal data, and the CSRF token on /auth/me).
 */
export function securityHeaders(options: { production: boolean; docs: boolean }) {
  const docs = `/${API_DOCS_PATH}`;
  return (req: Request, res: Response, next: NextFunction): void => {
    const onDocs = options.docs && (req.path === docs || req.path.startsWith(`${docs}/`) || req.path.startsWith(`${docs}-`));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', onDocs ? DOCS_CSP : API_CSP);
    if (options.production) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if (req.path.startsWith('/api/v1/')) res.setHeader('Cache-Control', 'no-store');
    next();
  };
}

/** Settings shared by the real server (main.ts) and the automated tests. */
export function configureApp(app: INestApplication): void {
  const env = app.get<Env>(ENV);
  const docs = apiDocsOn(env);
  const express = app.getHttpAdapter().getInstance();
  express.disable('x-powered-by');
  // Behind a reverse proxy the real client address (used for login rate limiting) is in X-Forwarded-For.
  express.set('trust proxy', env.TRUST_PROXY);
  // First: every request gets an id that the audit log and the activity recorder share (Module 4 "Changes").
  app.use(requestContextMiddleware);
  // Then the stopwatch: every answer is timed, and a slow one is written to the log (SLOW_REQUEST_MS). A test module built
  // without the monitoring module simply has no stopwatch.
  const metrics = app.get(MetricsService, { strict: false });
  if (metrics) app.use(requestTiming(metrics));
  app.use(securityHeaders({ production: env.NODE_ENV === 'production', docs }));
  app.use(cookieParser());
  // Module 14, part 2: Socket.IO on the same server (/socket.io), WebSocket only, Origin checked before the upgrade.
  app.useWebSocketAdapter(new RealtimeAdapter(app));
  app.setGlobalPrefix('api/v1', { exclude: [] });

  // The documentation lists every route and what it expects: not in production unless asked for (API_DOCS=on).
  if (!docs) return;
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('Aceva Digital System API')
      .setDescription('M1 hierarchy and access, M2 login and sessions, M3 employee profiles, M4 activity tracking.')
      .setVersion('0.1.0')
      .addCookieAuth('aceva_session')
      .build(),
  );
  // Docs live at /api/docs (outside the /api/v1 prefix).
  SwaggerModule.setup(API_DOCS_PATH, app, document);
}
