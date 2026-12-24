import { Component } from '@angular/core';

@Component({
  selector: 'pc-not-found',
  template: `<main class="flex min-h-screen items-center justify-center bg-base-200/50 p-6 text-base-content">
    <section class="pc-panel w-full max-w-md p-8 text-center">
      <img class="mx-auto mb-6 w-[168px]" src="assets/logo.png" alt="pplCRM" />
      <p class="pc-eyebrow">Error 404</p>
      <h1 class="mt-1 text-xl font-bold">Page not found</h1>
      <p class="mt-2 text-sm text-base-content/70">
        This address does not match any page. The link may be old, or the address may have a typing mistake.
      </p>
      <a href="/" class="btn btn-primary mt-6">Go to the home page</a>
    </section>
  </main>`,
})
export class NotFound {}
