import { module, test } from 'qunit'
import { setupApplicationTest } from 'ember-qunit'
import { visit } from '@ember/test-helpers'
import { role } from '@harnessed-ts/core'
import { ember } from '@harnessed-ts/ember'
import { PaletteHarness, ScribeHarness } from '@scribe-ts/test-support'

module('Acceptance | guide palette', function (hooks) {
  setupApplicationTest(hooks)

  test('Mod+K opens the palette, and a hit opens its page', async function () {
    await visit('/')
    const palette = new PaletteHarness(ember())
    await palette.should.be.absent()

    await ScribeHarness.at(ember(), role('main')).self.press('ControlOrMeta+k')
    await palette.type('parallel regions')
    await palette.labels.should.include('Parallel regions')

    await palette.choose('Parallel regions')
    await palette.should.be.absent()
    await ScribeHarness.at(ember(), role('heading', { level: 1 })).text.should.equal(
      'Parallel regions',
    )
  })

  test('the search of the header opens the palette on a section of a page', async function () {
    await visit('/')
    await ScribeHarness.at(ember(), role('link', { name: /^Search this site/ })).self.click()
    const palette = new PaletteHarness(ember())
    await palette.type('history')
    await palette.labels.should.include('States › History')
  })
})
