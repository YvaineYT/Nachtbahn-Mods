export default function (game, mod) {
  let set = {
    mode: 'H2R',
    powerBoost: 1.25,
    topSpeed: 400,
    scream: 0.1,
    hud: true
  }

  try {
    set = mod.settings({
      mode: { name: 'ECU map', choice: ['Track', 'H2R', 'Quali'], value: 'H2R' },
      powerBoost: { name: 'Punch', slider: [0.9, 1.6, 0.05], value: 1.25 },
      topSpeed: { name: 'Top speed', slider: [300, 440, 5], value: 400 },
      scream: { name: 'H2R scream', slider: [0, 1.5, 0.05], value: 0.1 },
      hud: { name: 'H2R HUD', switch: true, value: true }
    })
  } catch (_) {}

  const MODES = ['Track', 'H2R', 'Quali']

  let active = true
  let ctx = null
  let oscWhine = null
  let oscSub = null
  let shaper = null
  let filter = null
  let master = null
  let armed = false

  try {
    game.add.bike({
      id: 'ninjah2r_ult',
      name: 'Ninja H2R',
      line: 'Open-exhaust H2R tune with synthetic supercharger scream over solling.',
      like: 'solling',
      colour: '#090c10',
      mass: 214,
      power: 310,
      limit: 14500,
      tq: [
        [0, 48],
        [4, 105],
        [6, 142],
        [8, 162],
        [10, 174],
        [12, 178],
        [14, 166],
        [15, 86]
      ],
      gear: [0, 2.55, 2.02, 1.68, 1.44, 1.26, 1.12]
    })
  } catch (_) {}

  function modeMult() {
    if (set.mode === 'Track') return 0.92
    if (set.mode === 'Quali') return 1.16
    return 1.0
  }

  function applyTune() {
    try {
      const mult = set.powerBoost * modeMult()
      const cap = set.mode === 'Track' ? Math.min(set.topSpeed, 365) : set.topSpeed
      game.tune({
        power: mult,
        topSpeed: cap,
        grip: 1.8
      })
    } catch (_) {}
  }

  function makeDistortion(amount = 65) {
    const n = 512
    const curve = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1
      curve[i] = ((3 + amount) * x * 20 * (Math.PI / 180)) / (Math.PI + amount * Math.abs(x))
    }
    return curve
  }

  async function ensureSynth() {
    if (!active || armed || set.scream <= 0) return
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext
      if (!AudioCtx) return
      if (!ctx) ctx = new AudioCtx()
      if (ctx.state === 'suspended') await ctx.resume()

      oscWhine = ctx.createOscillator()
      oscWhine.type = 'sawtooth'
      oscWhine.frequency.value = 1200

      oscSub = ctx.createOscillator()
      oscSub.type = 'triangle'
      oscSub.frequency.value = 240

      filter = ctx.createBiquadFilter()
      filter.type = 'bandpass'
      filter.frequency.value = 3600
      filter.Q.value = 3.2

      shaper = ctx.createWaveShaper()
      shaper.curve = makeDistortion(85)
      shaper.oversample = '4x'

      const shelf = ctx.createBiquadFilter()
      shelf.type = 'highshelf'
      shelf.frequency.value = 4800
      shelf.gain.value = 9

      const comp = ctx.createDynamicsCompressor()
      comp.threshold.value = -14
      comp.knee.value = 12
      comp.ratio.value = 10

      master = ctx.createGain()
      master.gain.value = 0.0001

      oscWhine.connect(filter)
      oscSub.connect(filter)
      filter.connect(shaper)
      shaper.connect(shelf)
      shelf.connect(comp)
      comp.connect(master)
      master.connect(ctx.destination)

      oscWhine.start()
      oscSub.start()
      armed = true
    } catch (_) {}
  }

  function updateSynth(rpm, kmh) {
    if (set.scream <= 0) {
      stopSynth()
      return
    }
    if (!armed) {
      ensureSynth()
      return
    }
    if (!ctx || !oscWhine || !oscSub || !filter || !master) return

    const norm = Math.max(0, Math.min(1.2, rpm / 14500))
    const ecu = set.mode === 'Quali' ? 1.25 : set.mode === 'H2R' ? 1.12 : 0.95
    const now = ctx.currentTime

    oscWhine.frequency.setTargetAtTime(950 + norm * 4900 * ecu, now, 0.03)
    oscSub.frequency.setTargetAtTime(160 + norm * 780 * ecu, now, 0.04)
    filter.frequency.setTargetAtTime(2200 + norm * 4400, now, 0.04)
    filter.Q.setTargetAtTime(2.4 + norm * 3.8, now, 0.05)

    const boost = Math.pow(norm, 1.35) * set.scream * ecu
    const gainVal = Math.max(0.002, Math.min(0.45, boost * 0.35 + (kmh > 10 ? 0.03 : 0)))
    master.gain.setTargetAtTime(gainVal, now, 0.04)
  }

  function stopSynth() {
    try { oscWhine?.stop?.() } catch (_) {}
    try { oscSub?.stop?.() } catch (_) {}
    try { oscWhine?.disconnect?.() } catch (_) {}
    try { oscSub?.disconnect?.() } catch (_) {}
    oscWhine = null
    oscSub = null
    master = null
    armed = false
  }

  game.on('start', () => {
    applyTune()
    ensureSynth()
  })

  game.on('step', () => {
    const b = game.bike || {}
    const rpm = Number(b.rpm ?? b.engineRpm ?? 0) || 0
    const kmh = Number(b.kmh ?? b.speedKmh ?? (b.speed ? b.speed * 3.6 : 0)) || 0

    updateSynth(rpm, kmh)

    if (!set.hud) {
      try { game.screen.text('h2r_ult', '') } catch (_) {}
      return
    }
    try {
      game.screen.text(
        'h2r_ult',
        `H2R ${set.mode}  |  ${Math.round(kmh)} KM/H  |  ${Math.round(rpm)} RPM`,
        { x: 50, y: 4, size: 15, color: '#00e5a8' }
      )
    } catch (_) {}
  })

  game.keys.on('KeyY', () => {
    set.mode = MODES[(MODES.indexOf(set.mode) + 1) % MODES.length]
    applyTune()
    try { game.screen.say('ECU: ' + set.mode, 1.2) } catch (_) {}
  })

  game.on('end', () => {
    stopSynth()
    try { game.screen.text('h2r_ult', '') } catch (_) {}
  })

  mod.onOff(() => {
    active = false
    stopSynth()
    try { ctx?.close?.() } catch (_) {}
    try { game.screen.text('h2r_ult', '') } catch (_) {}
  })
}