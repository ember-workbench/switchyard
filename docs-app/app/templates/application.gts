import { LinkTo } from '@ember/routing'
import { pages } from 'docs-app/router'
import WorkbenchHeader from 'docs-app/components/workbench-header'
import WorkbenchFooter from 'docs-app/components/workbench-footer'
import GuidePalette from 'docs-app/guide-palette'

/** On phones the contents start collapsed, so the page isn't pushed below the fold. */
const WIDE = typeof matchMedia === 'function' && matchMedia('(min-width: 861px)').matches

<template>
  <WorkbenchHeader />
  <GuidePalette />

  <div class="guide-layout">
    <details class="guide-sidebar" open={{WIDE}}>
      <summary>Contents</summary>
      <nav aria-label="Guide">
        <ul>
          {{#each pages as |group|}}
            <li>
              {{group.title}}
              <ul>
                {{#each group.items as |page|}}
                  <li><LinkTo @route={{page.route}}>{{page.title}}</LinkTo></li>
                {{/each}}
              </ul>
            </li>
          {{/each}}
        </ul>
      </nav>
    </details>

    <main class="guide-main guide-prose">{{outlet}}</main>
  </div>

  <WorkbenchFooter />
</template>
