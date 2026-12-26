import '@angular/compiler';
import '@angular/localize/init';
import '@analogjs/vitest-angular/setup-zone';

import { vi } from 'vitest';

import { getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';

getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

(globalThis as any).fetch = vi.fn().mockResolvedValue({
  ok: true,
  text: () => Promise.resolve('<svg></svg>'),
});
