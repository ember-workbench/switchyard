<template>
  <h1>Testing</h1>
  <h2>Harnesses</h2>
  <p>
    Tests drive the UI through a <a href="https://ember-workbench.dev/harnessed/">harnessed</a> harness
    and check it with <code>@harnessed-ts/should</code>. Import
    <code>@harnessed-ts/should/register</code> once, in the test setup file.
  </p>
  <pre><code class="language-typescript">import '@harnessed-ts/should/register' // once, in the test setup file

@Harness(&lbrace; host: testId('fetcher') &rbrace;)
class FetcherHarness extends ComponentHarness &lbrace;
  @ByRole('button', &lbrace; name: 'Fetch' &rbrace;) private accessor fetchButton!: Query
  @ByTestId('status') private accessor statusLine!: Query

  fetch = () =&gt; this.fetchButton.click()
  status = () =&gt; this.statusLine.text()
&rbrace;</code></pre>
  <h2>Time</h2>
  <p><code>useManualClock(Fetch)</code> gives the machine a clock that moves only when you advance it. <code>@after</code> fires only then.</p>
  <pre><code class="language-typescript">import &lbrace; useManualClock &rbrace; from '@switchyard-ts/test'

const clock = useManualClock(Fetch)
const fetcher = renderFetcher() // a FetcherHarness
await fetcher.fetch()
await fetcher.status.should.equal('failed')
clock.advance(3000)
await fetcher.status.should.equal('retrying')</code></pre>
  <p>
    A machine with no UI has its own checks: <code>toBeIn</code> for Vitest and Jest, and
    <code>assert.machineIn</code> for QUnit.
  </p>
  <h2>Coverage</h2>
  <p><code>coverage(Fetch)</code> watches machines while your tests run. It reports the states that no test reached and the transitions that no test took.</p>
  <pre><code class="language-typescript">const cov = coverage(Fetch)
cov.track(fetch)
// … the test …
console.log(String(cov.report())) // states 4/5, transitions 5/7, and which</code></pre>
  <h2>Model-based tests</h2>
  <p>
    The machine already says what the UI must do. <code>@switchyard-ts/harnessed</code> walks its
    paths and turns each path into a test. The test drives the real UI through a
    <a href="https://ember-workbench.dev/harnessed/">harnessed</a> harness, and checks the screen after
    each step. If you add a state, tests that reach it appear. If you break a button, the path
    through it fails.
  </p>
  <pre><code class="language-typescript">for (const t of modelTests(&lbrace;
  machine: () =&gt; new Fetch(),
  events: &lbrace; fetch: h =&gt; h.fetch(), retry: h =&gt; h.retry() &rbrace;,
  states: &lbrace; idle: h =&gt; h.status.should.equal('idle'), … &rbrace;,
&rbrace;))
  test(t.name, () =&gt; t.run(renderFetcher()))</code></pre>
  <p><code>shortestPaths</code> and <code>simplePaths</code> give you the paths themselves, for any runner.</p>
  <h2>Guard branches</h2>
  <p>
    The coverage report also counts guard branches. A guard has two branches: allowed and blocked.
    A test must take each one. The report names each branch that no test took.
  </p>
  <h2>End-to-end tests against the design</h2>
  <p>
    The design page of a machine is the reference for its end-to-end tests. Each leaf state has a
    screen. In the app, <code>exposeMachine</code> puts the state on the element and records a
    trace for the coverage.
  </p>
  <pre><code class="language-typescript">import &lbrace; exposeMachine &rbrace; from '@switchyard-ts/test'

exposeMachine(order, &lbrace; name: 'payment', element: card &rbrace;)
// &lt;div data-machine="payment" data-state="payment.unpaid fulfilment.pending"&gt;</code></pre>
  <p>
    Give <code>modelTests</code> the screens and a <code>matchScreen</code> function. After each
    step, it compares the screen of each leaf state with its design. A state with no screen fails.
  </p>
  <pre><code class="language-typescript">import design from '../docs/machines/order/design'

for (const t of modelTests(&lbrace;
  machine: () =&gt; new OrderMachine(),
  events, states,
  screens: design.screens,
  matchScreen: (h, ref) =&gt; expect(h).toMatchDesign(ref),
&rbrace;))
  test(t.name, () =&gt; t.run(orderPage.card))</code></pre>
  <p>
    <code>toMatchDesign</code> comes from <code>@harnessed-ts/playwright/design</code>. Run Playwright
    with the <code>json</code> reporter. Then <code>switchyard design build --run</code> shows the
    result of each state on the design page. See <a href="#/design">Design</a>.
  </p>
</template>
