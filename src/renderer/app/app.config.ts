/**
 * Angular Application Configuration
 * Configures zoneless change detection and providers
 */

import {
  ApplicationConfig,
  ErrorHandler,
  inject,
  provideAppInitializer,
  provideZonelessChangeDetection,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import { TitleTooltipBridge } from './shared/tooltip/title-tooltip-bridge';
import { routes } from './app.routes';
import { CLIPBOARD_TOAST } from './core/services/clipboard-toast.token';
import { ToastService } from './core/services/toast.service';
import { RendererErrorHandler } from './core/services/renderer-error-handler';
import { RendererHeartbeatService } from './core/services/renderer-heartbeat.service';
import { MobileCompletionSyncService } from './core/services/mobile-completion-sync.service';
import { FinishedAutomationSessionCloser } from './core/services/finished-automation-session-closer.service';
import { VisibleAnimationsService } from './core/services/visible-animations.service';
import { NextAttentionSessionService } from './core/services/next-attention-session.service';

export const appConfig: ApplicationConfig = {
  providers: [
    // Zoneless change detection is stable and the default.
    provideZonelessChangeDetection(),

    // Router configuration
    provideRouter(routes),

    // Global error handler — forwards uncaught Angular errors to the
    // main-process logger so crashes appear in diagnostics bundles.
    { provide: ErrorHandler, useClass: RendererErrorHandler },

    // Freeze-detection heartbeat: main logs a stall when beats stop while the
    // renderer process is still alive.
    provideAppInitializer(() => {
      inject(RendererHeartbeatService).start();
    }),

    provideAppInitializer(() => { inject(TitleTooltipBridge).start(); }),
    provideAppInitializer(() => { inject(VisibleAnimationsService); }),
    provideAppInitializer(() => { inject(NextAttentionSessionService); }),

    // Reading a finished session on the desktop or the phone clears it on both.
    provideAppInitializer(() => { inject(MobileCompletionSyncService); }),

    // A scheduled job that finished with nothing left for James closes its session.
    provideAppInitializer(() => { inject(FinishedAutomationSessionCloser); }),

    {
      provide: CLIPBOARD_TOAST,
      useFactory: (toast: ToastService) => ({
        success: (text: string) => toast.show(text, 'success'),
        error: (text: string) => toast.show(text, 'error'),
      }),
      deps: [ToastService],
    },
  ],
};
