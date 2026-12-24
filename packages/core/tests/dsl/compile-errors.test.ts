// The errors that compiling a decorated class raises, and the label of an `or` guard.
import { describe, expect, it } from 'vitest'
import {
  after,
  history,
  Machine,
  or,
  region,
  State,
  transition,
  type TransitionConfig,
} from '../../src/index.js'

class Lamp extends State {
  declare private readonly brand: never
  static Off = Lamp.of('off')
  static On = Lamp.of('on')
}

class Door extends State {
  declare private readonly brand: never
  static Shut = Door.of('shut')
  static Open = Door.of('open')
}

describe('compile errors', () => {
  it('rejects an @after delay that names no getter', () => {
    class Bad extends Machine<Lamp> {
      @after('missing', { from: Lamp.Off, to: Lamp.On })
      switchOn() {}
    }
    expect(() => Bad.toConfig()).toThrow(/Bad: delay "missing" is not a getter on the class/)
  })

  it('rejects an `in` that names no region', () => {
    class Bad extends Machine<{ left: Lamp }> {
      @region(Lamp) accessor left!: Lamp

      @transition({ in: 'lfet' })
      nothing() {}
    }
    expect(() => Bad.toConfig()).toThrow(/^Bad: "lfet" is not one of its regions$/)
  })

  it('puts a transition with no `from` on the region of its history target', () => {
    class Room extends State<Lamp> {
      declare private readonly brand: never
      static Light = Room.of('light', { children: Lamp, history: 'shallow' })
      static Dark = Room.of('dark')
    }
    class House extends Machine<{ room: Room; door: Door }> {
      @region(Room) accessor room!: Room
      @region(Door) accessor door!: Door

      @transition({ to: history(Room.Light) })
      relight() {}
    }
    const config = House.toConfig()
    expect(config.on).toBeUndefined()
    expect(config.states!['room']!.on!['relight']).toMatchObject([
      { target: 'room.light.$history' },
    ])
  })

  it('names the root enum when two enums are not nested', () => {
    class Bad extends Machine<Lamp> {
      @transition({ from: Lamp.Off, to: Lamp.On })
      switchOn() {}

      @transition({ from: Door.Shut, to: Door.Open })
      open() {}
    }
    expect(() => Bad.toConfig()).toThrow(
      /Bad: states come from unrelated enums \(Lamp, Door\); declare static states = YourStates/,
    )
  })

  it('rejects a class that refers to no state', () => {
    class Bad extends Machine<Lamp> {
      @transition({})
      nothing() {}
    }
    expect(() => Bad.toConfig()).toThrow(/Bad: has no states; declare static states = YourStates/)
  })

  it('labels an `or` guard with the names of its parts', () => {
    class Switch extends Machine<Lamp> {
      get warm() {
        return true
      }

      get lit() {
        return false
      }

      @transition({ from: Lamp.Off, to: Lamp.On, guard: or('warm', 'lit') })
      flip() {}
    }
    const [flip] = Switch.toConfig().states!['off']!.on!['flip'] as TransitionConfig[]
    expect(flip!.guard!.name).toBe('warm || lit')
  })
})
