import { Table } from '@ember-joinery/ember'
import darkFrame from 'docs-app/modifiers/dark-frame'

<template>
  <h1>Design a machine</h1>
  <p>
    Before you build a screen, design its machine as one page that people can use. The page runs the
    real Switchyard machine with a rendered UI, a live chart and a live XML view. It also shows the
    machine as each target. The targets are xstate JSON, Mermaid, a Drizzle table, a Prisma model
    and server code. Each walkthrough on the page is also a check in the build.
  </p>
  <p>
    The <code>switchyard-design</code> skill makes such a page with a coding agent, and can publish
    it as a claude.ai artifact. The <code>switchyard design</code> command builds it.
  </p>
  <pre><code class="language-bash">npm i -D @switchyard-ts/cli @switchyard-ts/skills typescript
npx switchyard-skills   # writes the skills and the state machine rule into .claude/</code></pre>
  <p>
    Then ask the agent: <em>"Design the state machine for the checkout page."</em> The agent reads
    the code and asks 12 questions. It writes the walkthroughs first, then the model, then the UI.
  </p>

  <h2>Example: an order with payment</h2>
  <p>
    The build makes this page from
    <a href="https://github.com/ember-workbench/switchyard/tree/main/docs-app/designs/order">three files</a>.
    Play a walkthrough, or click the buttons in the rendered UI. The chart, the state readout and
    the log follow each event.
    <a href="./designs/order.html" target="_blank" rel="noopener noreferrer">Open the full page</a>.
  </p>
  <iframe class="design-frame" src="./designs/order.html" title="Order machine design" loading="lazy" {{darkFrame}}></iframe>

  <h2>The XML view</h2>
  <p>
    The <strong>XML (SCXML)</strong> tab is the same machine as W3C SCXML, and it is live. Send an
    event below. The active states and the transitions of the last event then have a mark. The
    reason for each transition is a comment above it. The state ids are the paths on the chart. So a
    person or an agent can read the XML and the chart together.
  </p>
  <iframe class="design-frame is-part" src="./designs/order.html#tab=xml&amp;embed=machine" title="The order machine as live SCXML" loading="lazy" {{darkFrame}}></iframe>
  <p>
    The build reads the XML back with <code>fromScxml</code> and compares the states and the
    transitions with the model. A difference fails the check, so the XML is always correct.
  </p>

  <h2>One machine, each target</h2>
  <p>
    The other tabs are the same machine in the format of each target.
    <code>@switchyard-ts/interop</code> generates the code from the class. No person writes it a
    second time.
  </p>
  <Table as |t|>
    <t.Header><t.Row><t.Head>Tab</t.Head><t.Head>Function</t.Head><t.Head>Use</t.Head></t.Row></t.Header>
    <t.Body>
      <t.Row><t.Cell>Class</t.Cell><t.Cell>the source</t.Cell><t.Cell>The Switchyard model. Its JSDoc is the notes and the reasons.</t.Cell></t.Row>
      <t.Row><t.Cell>XML (SCXML)</t.Cell><t.Cell><code>toScxml</code>, <code>fromScxml</code></t.Cell><t.Cell>The W3C format, for other tools and for a review.</t.Cell></t.Row>
      <t.Row><t.Cell>xstate</t.Cell><t.Cell><code>toXState</code></t.Cell><t.Cell>xstate v5 JSON, for Stately Studio.</t.Cell></t.Row>
      <t.Row><t.Cell>Mermaid</t.Cell><t.Cell><code>toMermaid</code></t.Cell><t.Cell>A diagram for a README or a pull request.</t.Cell></t.Row>
      <t.Row><t.Cell>Drizzle</t.Cell><t.Cell><code>toDrizzle</code></t.Cell><t.Cell>A table with one state column for each region.</t.Cell></t.Row>
      <t.Row><t.Cell>Prisma</t.Cell><t.Cell><code>toPrisma</code></t.Cell><t.Cell>A model with one state column for each region.</t.Cell></t.Row>
      <t.Row><t.Cell>Server</t.Cell><t.Cell><code>toRowCodec</code></t.Cell><t.Cell><code>toRow</code> and <code>fromRow</code>: the row functions for the server.</t.Cell></t.Row>
    </t.Body>
  </Table>
  <iframe class="design-frame is-part" src="./designs/order.html#tab=drizzle&amp;embed=machine" title="The order machine as a Drizzle table" loading="lazy" {{darkFrame}}></iframe>
  <p>
    On the server, the same class makes each change. Load the row. Restore the machine. Send the
    event. Write the row back:
  </p>
  <pre><code class="language-typescript">import &lbrace; eq &rbrace; from 'drizzle-orm'
import &lbrace; orders &rbrace; from './schema'          // from toDrizzle(OrderMachine)
import &lbrace; fromRow, toRow &rbrace; from './order-row' // from toRowCodec(OrderMachine)

await db.transaction(async tx =&gt; &lbrace;
  const [row] = await tx.select().from(orders).where(eq(orders.id, id)).for('update')
  const order = fromRow(new OrderMachine(), row)
  order.paymentAuthorized()
  await tx.update(orders).set(toRow(order)).where(eq(orders.id, id))
&rbrace;)</code></pre>
  <p>
    A machine with a history state has no row form, and its tabs say so.
  </p>

  <h2>Example: a text editor</h2>
  <p>
    A larger machine. The selection, the format toolbar, the find bar, the save and the mode change
    independently. So each one is a region.
    <a href="./designs/text-editor.html" target="_blank" rel="noopener noreferrer">Open the full page</a>.
  </p>
  <iframe class="design-frame" src="./designs/text-editor.html" title="Text editor machine design" loading="lazy" {{darkFrame}}></iframe>

  <h2>The three files</h2>
  <Table as |t|>
    <t.Header><t.Row><t.Head>File</t.Head><t.Head>What it is</t.Head></t.Row></t.Header>
    <t.Body>
      <t.Row><t.Cell><code>machine.ts</code></t.Cell><t.Cell>The model. The JSDoc of a state is its note. The JSDoc of an event is the reason of its transitions.</t.Cell></t.Row>
      <t.Row><t.Cell><code>design.ts</code></t.Cell><t.Cell><code>defineDesign(&lbrace;...&rbrace;)</code>: the events for the console, the actions, the inputs and the walkthroughs.</t.Cell></t.Row>
      <t.Row><t.Cell><code>ui.html</code></t.Cell><t.Cell>The rendered UI. <code>data-send</code> sends an event. <code>data-when</code> shows a part in a state.</t.Cell></t.Row>
    </t.Body>
  </Table>
  <pre><code class="language-bash">npx switchyard design new docs/machines/checkout --title "Checkout machine" --class CheckoutMachine --owner "Web team"
npx switchyard design check docs/machines/checkout   # the type check, the words, the walkthroughs
npx switchyard design build docs/machines/checkout   # writes machine.html</code></pre>
  <p>
    <code>check</code> fails for a state with no note, a transition with no reason, or an action
    with no line. It also fails for a UI binding that names an unknown state or event. It fails too
    for a walkthrough step that does not give the result that it states. In an Ember app, add
    <code>--legacy</code>.
  </p>

  <h2>Screens: the reference for the tests</h2>
  <p>
    The design page is the reference for the end-to-end tests. Give each leaf state a screen in
    <code>screens</code> in <code>design.ts</code>. A screen is a standalone HTML page with
    <code>data-design-root</code> and a <code>data-region</code> on each part that a test compares.
    A state with no UI change has <code>&lbrace; ui: false, why &rbrace;</code>.
  </p>
  <pre><code class="language-typescript">screens: &lbrace;
  'payment.unpaid': 'screens/order.html#payment=unpaid',
  'payment.declined': 'screens/order.html#payment=declined',
&rbrace;,</code></pre>
  <p>
    <code>check</code> fails for a leaf with no screen. <code>design gherkin</code> writes a scenario
    for each walkthrough. Each step checks the state and compares the screen with its design.
    <code>build --run</code> reads a Playwright JSON report and marks each state on the page.
  </p>
  <pre><code class="language-bash">npx switchyard design gherkin docs/machines/order --subject 'order card' --out e2e/order.feature
npx switchyard design build docs/machines/order --run test-results/report.json
# for example: screens: 17 match, 0 fail, 2 not reached
# States 19 of 19 · Transitions 24 of 26 · Guard branches 3 of 4 · Screens that match 17 of 17</code></pre>
  <p>See <a href="#/testing">Testing</a> for the app side.</p>

  <h2>The rule</h2>
  <p>
    <code>npx switchyard-skills</code> also writes
    <code>.claude/rules/switchyard-state-machines.md</code>. It tells an agent how to identify an
    implicit state machine. One sign is a status field with three or more values where some changes
    are not permitted. Other signs are flags that depend on each other, and a change that has a
    guard or an effect. Such code becomes a <code>Machine</code> class. Independent values do not.
  </p>
</template>
