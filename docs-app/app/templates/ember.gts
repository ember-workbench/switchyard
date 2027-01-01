<template>
  <h1>In Ember</h1>
  <p>Import <code>@switchyard-ts/ember</code> once, in your app. That import makes machines tracked. It also turns their timers and invokes into test waiters.</p>
  <pre><code class="language-typescript">// app/app.ts
import '@switchyard-ts/ember'</code></pre>
  <h2>In a component</h2>
  <pre><code class="language-typescript">import &lbrace; machine, send, can, matches &rbrace; from '@switchyard-ts/ember'

export default class UserCard extends Component &lbrace;
  fetch = machine(this, new Fetch()) // started now, stopped when the component is destroyed

  &lt;template&gt;
    \{{#if this.fetch.state.isLoading&rbrace;&rbrace;Loading…\{{/if&rbrace;&rbrace;
    \{{#if (matches this.fetch FetchState.Done)&rbrace;&rbrace;\{{this.fetch.user&rbrace;&rbrace;\{{/if&rbrace;&rbrace;
    &lt;button disabled=\{{if (can this.fetch FetchState.Loading via=this.fetch.retry) false true}} \{{on "click" (send this.fetch "retry")}}&gt;Retry&lt;/button&gt;
  &lt;/template&gt;
&rbrace;</code></pre>
  <ul>
    <li>Ember tracks each value that a template reads from a machine (<code>state</code>, <code>matches</code>, <code>can</code>, <code>status</code>, <code>actors</code>). Context is your own <code>@tracked</code> fields.</li>
    <li><code>machine(owner, instance)</code> ties the machine to the lifetime of the owner. When Ember destroys the owner, the machine stops. It also aborts its invokes and clears its timers.</li>
  </ul>
  <h2>On a service</h2>
  <p>Everything that injects a service shares a machine on that service. The session in the <a href="#/persistence">persistence</a> example is such a machine.</p>
  <pre><code class="language-typescript">export default class AuthService extends Service &lbrace;
  session = machine(this, new Auth())
&rbrace;</code></pre>
  <h2>In a template, with ember-resources</h2>
  <pre><code class="language-typescript">import &lbrace; machineResource &rbrace; from '@switchyard-ts/ember/resource'

&lt;template&gt;
  \{{#let (machineResource Fetch) as |fetch|&rbrace;&rbrace;…\{{/let&rbrace;&rbrace;
&lt;/template&gt;</code></pre>
  <p>To change it, copy its source into your app (<a href="#/copy">Copy the source</a>):</p>
  <pre><code class="language-bash">npx @switchyard-ts/cli add resource</code></pre>
  <h2>Decorators</h2>
  <p>
    Ember apps compile decorators with decorator-transforms (legacy semantics). Switchyard's
    decorators work in both modes. The one difference is fields. Write
    <code>@is() declare isIdle: boolean</code> and <code>@region(Toggle) declare bold: Toggle</code>
    where standard decorators use <code>accessor</code>.
  </p>
  <h2>Tests</h2>
  <p>
    <code>await settled()</code> waits for <code>@invoke</code> promises and <code>@after</code>
    timers. A long timer makes <code>settled()</code> wait until the timer ends. So give such
    machines a manual clock with <code>useManualClock</code>. QUnit gets
    <code>assert.machineIn(m, State.X)</code> from
    <code>setupMachineAssertions(assert)</code>.
  </p>
</template>
