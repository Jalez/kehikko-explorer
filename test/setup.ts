/* The shared test preload (protocol 2.104.0): the running app's environment never reaches a test. */
import 'kehikot-module-protocol/testing/setup'

import { GlobalRegistrator } from '@happy-dom/global-registrator'

/**
 * A document, for the tests that render one.
 *
 * Registered globally rather than per-file because half the value of these
 * tests is that they run the real components — the words on screen are the
 * thing being asserted, and a fake renderer would let a component say something
 * different from what it says in a browser.
 */
GlobalRegistrator.register()

/**
 * A `ResizeObserver`, which happy-dom does not ship.
 *
 * Both the virtualizer and this app's own height measurement construct one at
 * mount, and without a global the render throws before a single row is drawn —
 * a component test that fails with `ResizeObserver is not defined` says nothing
 * about the component.
 *
 * It observes nothing and never fires, and that is the honest stub: a test that
 * asserted on a resize would be asserting on this file's behaviour rather than
 * on the app's. What the render tests check is what is on screen at a given
 * size, which is a matter of the elements and their classes.
 */
if (!('ResizeObserver' in globalThis)) {
  class Stub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = Stub
}

/* A blip is not an outage (protocol 2.183.0): the page asks again quietly and says down only after 10 s. These tests
   are about what the page shows once its server IS down, so here it is down at the first failure; the quiet retries
   are the protocol's own to test. */
/* Imported here, after the DOM above is registered: a static import is hoisted above it. */
const { standingRules } = await import('kehikot-module-protocol/client')
standingRules({ retries: [], downAfterMs: 0 })
