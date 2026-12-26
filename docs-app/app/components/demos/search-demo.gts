// The guide's search box is Scribe's <Search>, on Joinery parts. Scribe is a docs-app
// devDependency only: Scribe depends on Switchyard, so no Switchyard package can depend on it.
import { Search } from '@scribe-ts/ember'
import { people, scribe } from 'docs-app/search/people'
import source from 'docs-app/search/people.ts?raw'

<template>
  <article class="example">
    <header><strong class="example-title">Search people, with Scribe</strong> <small>live</small></header>
    <div class="example-demo">
      <Search @provider={{scribe.people}} @index={{people}} class="search-demo" as |s|>
        <s.Input placeholder="Search people" aria-label="Search people" />
        <s.Error />
        <s.Empty />
        <s.Results as |hit|>
          <s.Hit><s.Highlight @hit={{hit}} @field="name" /> · {{hit.document.field}}</s.Hit>
        </s.Results>
      </Search>
    </div>
    <details>
      <summary>Source</summary>
      <pre><code class="language-typescript">{{source}}</code></pre>
    </details>
  </article>
</template>
