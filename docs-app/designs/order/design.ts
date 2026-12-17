// Order machine: the words and the wiring that the model does not carry.
import { defineDesign } from '@switchyard-ts/cli/design'
import { OrderMachine, Refund } from './machine'

const TOTAL = '$86.40'

export default defineDesign<OrderMachine>({
  title: 'Order machine',
  summary:
    'An order with a card payment and a warehouse. The order, the payment and the fulfilment change independently. The server keeps one row for each order, with one column for each region.',
  status: 'Draft',
  owner: 'Switchyard',
  changelog: [
    { date: '2026-12-01', author: 'Switchyard', change: 'First draft.' },
    {
      date: '2026-12-17',
      author: 'Switchyard',
      change: 'A screen for each state, for the design check of the end-to-end tests.',
    },
  ],
  machine: OrderMachine,
  links: [],
  inputs: {
    isStaff: { label: 'Signed in as staff', value: false },
  },
  create: input => new OrderMachine({ isStaff: () => input.isStaff as boolean }),
  events: {
    Customer: {
      placeOrder: { say: 'A click on Place order' },
      retryPayment: { say: 'A click on Try the card again' },
      cancelOrder: { say: 'A click on Cancel order, then on Yes, cancel the order' },
    },
    Staff: {
      startRefund: { say: 'A click on Refund, then on Yes, refund the payment' },
    },
    'Payment provider': {
      paymentAuthorized: { say: 'The provider put a hold on the card' },
      paymentDeclined: { say: 'The provider declined the card' },
      paymentCaptured: { say: 'The provider took the money' },
      paymentRefunded: { say: 'The provider returned the money' },
      refundFailed: { say: 'The provider did not return the money' },
    },
    Warehouse: {
      pickStarted: { say: 'The warehouse started to pick the items' },
      orderShipped: { say: 'The warehouse gave the parcel to the carrier' },
      orderDelivered: { say: 'The carrier delivered the parcel' },
      returnReceived: { say: 'The warehouse received the parcel again' },
    },
  },
  actions: {
    reserveStock: 'The server asks the warehouse to hold the items for this order.',
    chargeCard:
      'The server asks the payment provider for a hold on the card. The provider sends paymentAuthorized or paymentDeclined.',
    sendDeclineNotice: 'The server sends an email: the card was declined.',
    startPicking: 'The server sends the order to the warehouse. The warehouse sends pickStarted.',
    capturePayment:
      'The server asks the payment provider to take the money. The provider sends paymentCaptured.',
    sendShippingNotice: 'The server sends an email with the parcel number.',
    sendReceipt: 'The server sends an email with the receipt.',
    sendCancelNotice: 'The server sends an email: the order is cancelled.',
    voidPayment: 'The server asks the payment provider to remove the hold from the card.',
    releaseStock: 'The server tells the warehouse to put the items on the shelf again.',
    refundPayment:
      'The server asks the payment provider to return the money. The provider sends paymentRefunded or refundFailed.',
    sendRefundNotice: 'The server sends an email: the money is on its way to the card.',
    restockItems: 'The server adds the returned items to the stock count.',
  },
  reasons: {
    'always@payment.unpaid':
      'The order is placed, so the payment starts. The server asks for a hold on the card.',
    'always@payment.authorizing':
      'The order is cancelled, so the payment stops. A late answer from the provider has no effect.',
    'always@payment.authorized':
      'The order is cancelled, so the server removes the hold from the card.',
    'always@fulfilment.pending':
      'The order is cancelled, so the warehouse does not pick it. The items go to other orders.',
    'always@fulfilment.picking':
      'The order is cancelled, so the warehouse stops the pick. The items go to other orders.',
    'always@order.placed': 'The parcel is delivered, so the order is complete.',
  },
  watch: {
    Balance: m =>
      m.payment.isAuthorized
        ? `${TOTAL} on hold`
        : m.payment.isCaptured
          ? `${TOTAL} paid`
          : m.matches(Refund.Requested)
            ? `${TOTAL} paid, refund in progress`
            : m.matches(Refund.Failed)
              ? `${TOTAL} paid, refund failed`
              : m.matches(Refund.Refunded)
                ? `${TOTAL} refunded`
                : 'Nothing charged',
    'Can cancel': m =>
      m.canCancel ? 'yes' : m.order.isPlaced ? 'no: the parcel left the warehouse' : 'no',
    'Can refund': (m, input) =>
      m.canRefund ? 'yes' : input.isStaff ? 'no: no money to return' : 'no: staff only',
  },
  // The timeline: mark each step before the active one as done.
  draw: ({ machine, root }) => {
    const steps = ['pending', 'picking', 'shipped', 'delivered']
    const at = steps.indexOf(machine.fulfilment.value)
    for (const el of root.querySelectorAll<HTMLElement>('[data-step]')) {
      const i = steps.indexOf(el.dataset.step!)
      // A returned parcel was delivered first, so each step is done.
      el.dataset.mark = machine.fulfilment.isReturned || i < at ? 'done' : i === at ? 'now' : ''
    }
  },
  // The design of each state: screens/order.html opens the UI in the configuration of the hash.
  // A Playwright test drives the app into each state and compares its screen with this design.
  screens: {
    'order.open': 'screens/order.html#order=open',
    'order.placed': 'screens/order.html#order=placed&payment=authorized',
    'order.cancelled': 'screens/order.html#order=cancelled&payment=voided&fulfilment=cancelled',
    'order.completed': 'screens/order.html#order=completed&payment=captured&fulfilment=delivered',
    'payment.unpaid': 'screens/order.html#order=open&payment=unpaid',
    'payment.authorizing': 'screens/order.html#order=placed&payment=authorizing',
    'payment.declined': 'screens/order.html#order=placed&payment=declined',
    'payment.authorized': 'screens/order.html#order=placed&payment=authorized&fulfilment=pending',
    'payment.captured': 'screens/order.html#order=placed&payment=captured&fulfilment=shipped',
    'payment.refund.requested':
      'screens/order.html#order=completed&payment=refund.requested&fulfilment=delivered',
    'payment.refund.refunded':
      'screens/order.html#order=completed&payment=refund.refunded&fulfilment=returned',
    'payment.refund.failed':
      'screens/order.html#order=completed&payment=refund.failed&fulfilment=delivered',
    'payment.voided': 'screens/order.html#order=cancelled&payment=voided&fulfilment=cancelled',
    'fulfilment.pending': 'screens/order.html#order=placed&payment=authorized&fulfilment=pending',
    'fulfilment.picking': 'screens/order.html#order=placed&payment=authorized&fulfilment=picking',
    'fulfilment.shipped': 'screens/order.html#order=placed&payment=captured&fulfilment=shipped',
    'fulfilment.delivered':
      'screens/order.html#order=completed&payment=captured&fulfilment=delivered',
    'fulfilment.returned':
      'screens/order.html#order=completed&payment=refund.refunded&fulfilment=returned',
    'fulfilment.cancelled':
      'screens/order.html#order=cancelled&payment=voided&fulfilment=cancelled',
  },
  tours: [
    {
      name: 'Place, pay, ship and deliver',
      steps: [
        {
          say: 'The customer has a basket. Nothing is charged and nothing is picked.',
          expect: { order: 'open', payment: 'unpaid', fulfilment: 'pending' },
        },
        {
          say: 'Click Place order. The server holds the stock and asks for a hold on the card.',
          send: 'placeOrder',
          expect: { order: 'placed', payment: 'authorizing' },
          emits: ['reserveStock', 'chargeCard'],
        },
        {
          say: 'The provider puts a hold on the card. The server sends the order to the warehouse.',
          send: 'paymentAuthorized',
          expect: { payment: 'authorized', fulfilment: 'pending' },
          emits: ['startPicking'],
        },
        {
          say: 'The warehouse starts to pick the items.',
          send: 'pickStarted',
          expect: { fulfilment: 'picking' },
        },
        {
          say: 'The parcel leaves the warehouse. Only now the server takes the money.',
          send: 'orderShipped',
          expect: { fulfilment: 'shipped', payment: 'authorized' },
          emits: ['capturePayment', 'sendShippingNotice'],
        },
        {
          say: 'The provider took the money. The customer gets a receipt.',
          send: 'paymentCaptured',
          expect: { payment: 'captured' },
          emits: ['sendReceipt'],
        },
        {
          say: 'The carrier delivers the parcel. The order is complete.',
          send: 'orderDelivered',
          expect: { fulfilment: 'delivered', order: 'completed', payment: 'captured' },
        },
      ],
    },
    {
      name: 'A declined card, then a retry',
      steps: [
        {
          say: 'The customer places the order.',
          send: 'placeOrder',
          expect: { order: 'placed', payment: 'authorizing' },
        },
        {
          say: 'The warehouse cannot start: the card has no hold. The event does nothing.',
          send: 'pickStarted',
          expect: { fulfilment: 'pending' },
        },
        {
          say: 'The provider declines the card. The customer gets an email.',
          send: 'paymentDeclined',
          expect: { payment: 'declined', order: 'placed' },
          emits: ['sendDeclineNotice'],
        },
        {
          say: 'Click Try the card again. The server asks for a hold again.',
          send: 'retryPayment',
          expect: { payment: 'authorizing' },
          emits: ['chargeCard'],
        },
        {
          say: 'This time the provider puts a hold on the card.',
          send: 'paymentAuthorized',
          expect: { payment: 'authorized' },
          emits: ['startPicking'],
        },
        {
          say: 'Now the warehouse can start.',
          send: 'pickStarted',
          expect: { fulfilment: 'picking' },
        },
      ],
    },
    {
      name: 'Cancel before the parcel ships',
      steps: [
        { say: 'The customer places the order.', send: 'placeOrder' },
        {
          say: 'The provider puts a hold on the card.',
          send: 'paymentAuthorized',
          expect: { payment: 'authorized' },
        },
        {
          say: 'The warehouse starts to pick the items.',
          send: 'pickStarted',
          expect: { fulfilment: 'picking' },
        },
        {
          say: 'Click Cancel order, then confirm. The hold goes away and the pick stops.',
          send: 'cancelOrder',
          expect: { order: 'cancelled', payment: 'voided', fulfilment: 'cancelled' },
          emits: ['sendCancelNotice', 'voidPayment', 'releaseStock'],
        },
        {
          say: 'A late message from the warehouse has no effect.',
          send: 'orderShipped',
          expect: { fulfilment: 'cancelled', payment: 'voided' },
        },
      ],
    },
    {
      name: 'Cancel before the bank answers',
      steps: [
        {
          say: 'The customer places the order. The bank did not answer yet.',
          send: 'placeOrder',
          expect: { payment: 'authorizing' },
        },
        {
          say: 'Click Cancel order, then confirm. The server stops the payment.',
          send: 'cancelOrder',
          expect: { order: 'cancelled', payment: 'voided', fulfilment: 'cancelled' },
          emits: ['voidPayment'],
        },
        {
          say: 'The answer of the bank comes late. It has no effect.',
          send: 'paymentAuthorized',
          expect: { payment: 'voided' },
        },
        {
          say: 'A cancelled order cannot be cancelled again.',
          send: 'cancelOrder',
          expect: { order: 'cancelled' },
        },
      ],
    },
    {
      name: 'No cancel after the parcel ships',
      steps: [
        { say: 'The customer places the order.', send: 'placeOrder' },
        { say: 'The provider puts a hold on the card.', send: 'paymentAuthorized' },
        { say: 'The warehouse starts to pick the items.', send: 'pickStarted' },
        {
          say: 'The parcel leaves the warehouse.',
          send: 'orderShipped',
          expect: { fulfilment: 'shipped' },
        },
        {
          say: 'Click Cancel order, then confirm. The guard stops it: nothing changes.',
          send: 'cancelOrder',
          expect: { order: 'placed', fulfilment: 'shipped', payment: 'authorized' },
        },
        {
          say: 'The provider took the money.',
          send: 'paymentCaptured',
          expect: { payment: 'captured' },
        },
        {
          say: 'The carrier delivers the parcel. The order is complete.',
          send: 'orderDelivered',
          expect: { order: 'completed' },
        },
        {
          say: 'A complete order cannot be cancelled. Staff can refund it.',
          send: 'cancelOrder',
          expect: { order: 'completed', payment: 'captured' },
        },
      ],
    },
    {
      name: 'A return and a refund',
      steps: [
        { say: 'The customer places the order.', send: 'placeOrder' },
        { say: 'The provider puts a hold on the card.', send: 'paymentAuthorized' },
        {
          say: 'A member of staff tries a refund. No money was taken, so nothing occurs.',
          input: { isStaff: true },
          send: 'startRefund',
          expect: { payment: 'authorized' },
        },
        { say: 'The warehouse starts to pick the items.', send: 'pickStarted' },
        { say: 'The parcel leaves the warehouse.', send: 'orderShipped' },
        {
          say: 'The provider took the money.',
          send: 'paymentCaptured',
          expect: { payment: 'captured' },
        },
        {
          say: 'The carrier delivers the parcel.',
          send: 'orderDelivered',
          expect: { order: 'completed' },
        },
        {
          say: 'The customer sends the parcel back. The warehouse counts the items.',
          send: 'returnReceived',
          expect: { fulfilment: 'returned', order: 'completed' },
          emits: ['restockItems'],
        },
        {
          say: 'The customer cannot refund the payment. Only staff can.',
          input: { isStaff: false },
          send: 'startRefund',
          expect: { payment: 'captured' },
        },
        {
          say: 'A member of staff clicks Refund, then confirms. The server asks for the money.',
          input: { isStaff: true },
          send: 'startRefund',
          expect: { payment: 'refund.requested' },
          emits: ['refundPayment'],
        },
        {
          say: 'The provider cannot return the money now.',
          send: 'refundFailed',
          expect: { payment: 'refund.failed' },
        },
        {
          say: 'Staff click Refund again and confirm. The server asks the provider again.',
          send: 'startRefund',
          expect: { payment: 'refund.requested' },
          emits: ['refundPayment'],
        },
        {
          say: 'The provider returns the money. The customer gets an email.',
          send: 'paymentRefunded',
          expect: { payment: 'refund.refunded', order: 'completed' },
          emits: ['sendRefundNotice'],
        },
      ],
    },
  ],
})
