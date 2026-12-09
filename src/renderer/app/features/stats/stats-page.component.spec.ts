import { Component, input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CommonModule } from '@angular/common';
import { describe, expect, it, vi } from 'vitest';
import type { EChartsOption } from 'echarts';
import { StatsPageComponent } from './stats-page.component';
import { StatsIpcService } from '../../core/services/ipc/stats-ipc.service';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';

@Component({ selector: 'app-echarts-themed', standalone: true, template: '' })
class ChartStubComponent {
  readonly options = input<EChartsOption | null>(null);
  readonly loading = input(false);
  readonly height = input('');
  readonly emptyMessage = input('');
}

async function renderStats(data: unknown): Promise<HTMLElement> {
  TestBed.resetTestingModule();
  TestBed.overrideComponent(StatsPageComponent, {
    set: { imports: [CommonModule, ChartStubComponent, AioTooltipDirective] },
  });
  await TestBed.configureTestingModule({
    imports: [StatsPageComponent],
    providers: [{ provide: StatsIpcService, useValue: {
      statsGetStats: vi.fn().mockResolvedValue({ success: true, data }),
      statsExport: vi.fn(),
    } }],
  }).compileComponents();
  const fixture = TestBed.createComponent(StatsPageComponent);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('StatsPageComponent metric cards', () => {
  it('shows the sessions, messages and cost cards and no token card', async () => {
    const page = await renderStats({ totalSessions: 4, totalMessages: 12, totalTokens: 999, totalCost: 1.5,
      sessions: [], toolUsage: {}, messagesPerSession: [] });
    const labels = Array.from(page.querySelectorAll('.metric-card .metric-label')).map(el => el.textContent?.trim());
    expect(labels).toEqual(['Total Sessions', 'Total Messages', 'Total Cost']);
    expect(page.textContent).not.toContain('Total Tokens');
  });
});
