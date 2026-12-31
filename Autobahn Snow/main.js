// ASCII-only header for NACHTBAHN mod loader compatibility.
export default function (game, mod) {
  const set = mod.settings({
    toggleKey: { name: 'Toggle snow key', key: 'KeyK', value: 'KeyK' },
    gripKey:   { name: 'Toggle grip key', key: 'KeyJ', value: 'KeyJ' },
    hudKey:    { name: 'Toggle keybind HUD', key: 'KeyH', value: 'KeyH' },
    snowfall:  { name: 'Snowfall intensity', slider: [200, 6000, 200], value: 3200 },
    grip:      { name: 'Road grip', slider: [0.4, 1.4, 0.05], value: 0.75 },
    whiteout:  { name: 'Snow fog', slider: [0.5, 4, 0.1], value: 1.6 },
    buildup:   { name: 'Visor fog & snow', slider: [0.2, 2.5, 0.1], value: 1.2 },
    // settings of the snow on the bike
    blow:      { name: 'Bike snow builds up below', slider: [20, 250, 10], value: 80, unit: 'km/h' },
    seconds:   { name: 'Time until the most snow', slider: [3, 60, 1], value: 12, unit: 's' },
    most:      { name: 'Most snow on the bike', slider: [5, 100, 1], value: 18, unit: '%' },
    least:     { name: 'Snow that always stays', slider: [0, 30, 1], value: 5, unit: '%' },
    white:     { name: 'How white', slider: [30, 100, 5], value: 80, unit: '%' },
    info:      { name: 'Show info for bug reports', switch: true, value: false }
  })

  let snowOn = Boolean(mod.load('snow_on', 1))
  let hudVisible = Boolean(mod.load('hud_visible', 1))
  let gripOverride = null
  let lastCount = -1
  let lastPos = null
  let visorFog = 0
  let spawnTimer = 0
  let clock = 0
  let gust = 1

  let flakes = null
  try {
    flakes = game.add.flakes({
      count: 0,
      size: 0.035,
      color: '#f4f8ff',
      fall: 1.5,
      sway: 0.65
    })
  } catch (_) {}

  function keyLabel(code) {
    if (!code) return '?'
    if (code.startsWith('Key')) return code.slice(3)
    if (code.startsWith('Digit')) return code.slice(5)
    return code
  }

  // Track rider posture (tucked/lying vs upright) via keyboard fallback + bike state.
  let tuckKeyHeld = false
  function onKeyDown(e) {
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'KeyC') {
      tuckKeyHeld = true
    }
  }
  function onKeyUp(e) {
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'KeyC') {
      tuckKeyHeld = false
    }
  }
  try {
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
  } catch (_) {}

  function getTuckFactor() {
    try {
      const b = game.bike
      if (b) {
        if (typeof b.tuck === 'number') return Math.max(0, Math.min(1, b.tuck))
        if (typeof b.tuck === 'boolean') return b.tuck ? 1 : 0
        if (typeof b.crouch === 'number') return Math.max(0, Math.min(1, b.crouch))
        if (typeof b.crouch === 'boolean') return b.crouch ? 1 : 0
        if (typeof b.tucked === 'boolean') return b.tucked ? 1 : 0
      }
    } catch (_) {}
    return tuckKeyHeld ? 1 : 0
  }

  // 2D overlay container
  const layer = game.screen.layer()
  layer.style.pointerEvents = 'none'
  layer.style.overflow = 'hidden'

  // Top-right keybind legend (toggleable via hudKey).
  const keyHud = document.createElement('div')
  keyHud.style.cssText = [
    'position:fixed',
    'right:18px',
    'top:14px',
    'padding:8px 12px',
    'background:rgba(20,22,26,0.78)',
    'border-right:3px solid #7ec4ff',
    'color:#eef4fc',
    'font-family:system-ui,-apple-system,sans-serif',
    'font-size:13px',
    'line-height:1.45',
    'text-align:right',
    'pointer-events:none',
    'z-index:25'
  ].join(';')

  function syncKeyHud() {
    const activeGrip = gripOverride !== null ? gripOverride : set.grip
    const gripState = snowOn ? (activeGrip < 1 ? 'Ice' : 'Dry-ish') : 'Normal'
    keyHud.innerHTML = [
      `<b>${keyLabel(set.toggleKey)}</b>: Snow (${snowOn ? 'ON' : 'OFF'})`,
      `<b>${keyLabel(set.gripKey)}</b>: Grip (${gripState})`,
      `<b>${keyLabel(set.hudKey)}</b>: Toggle HUD`
    ].join('<br>')
    keyHud.style.display = hudVisible && game.riding ? 'block' : 'none'
  }

  layer.append(keyHud)

  // Soft semi-transparent fogging along the bottom helmet/screen edge.
  const fogBar = document.createElement('div')
  fogBar.style.position = 'fixed'
  fogBar.style.left = '0'
  fogBar.style.right = '0'
  fogBar.style.bottom = '0'
  fogBar.style.height = '34vh'
  fogBar.style.pointerEvents = 'none'
  fogBar.style.background =
    'radial-gradient(ellipse at 50% 100%, rgba(240,247,255,0.68) 0%, rgba(230,242,255,0.32) 44%, rgba(230,242,255,0) 78%)'
  fogBar.style.opacity = '0'
  fogBar.style.transition = 'opacity 0.2s linear'
  layer.append(fogBar)

  // Visor snow particles (streak left on left side, right on right side)
  const splatWrap = document.createElement('div')
  splatWrap.style.position = 'fixed'
  splatWrap.style.inset = '0'
  splatWrap.style.pointerEvents = 'none'
  layer.append(splatWrap)

  const splats = []

  function clearSplats() {
    for (const s of splats) {
      try { s.el.remove() } catch (_) {}
    }
    splats.length = 0
  }

  function spawnSplat(kmh, tuck, snowRatio) {
    const maxSplats = Math.round(12 + snowRatio * 34)
    if (splats.length >= maxSplats) return

    const el = document.createElement('div')
    const x = 6 + Math.random() * 88
    const y = tuck > 0.5 ? (10 + Math.random() * 34) : (14 + Math.random() * 58)
    const side = x < 50 ? -1 : 1
    const distFromCenter = Math.abs(x - 50) / 50

    const size = (3.5 + Math.random() * 8.5) * (0.75 + snowRatio * 0.45)
    el.style.position = 'absolute'
    el.style.left = x + '%'
    el.style.top = y + '%'
    el.style.width = size + 'px'
    el.style.height = size * 0.75 + 'px'
    el.style.borderRadius = '999px'
    el.style.background = 'rgba(246, 251, 255, 0.88)'
    el.style.boxShadow = '0 0 5px rgba(225, 240, 255, 0.6)'
    el.style.transform = 'translate(-50%, -50%)'
    splatWrap.append(el)

    const speedFactor = Math.min(1, kmh / 200)
    const windMul = 1.0 - tuck * 0.38
    const life = (0.24 + (1 - speedFactor) * 0.78) * (1.0 + tuck * 0.25)
    const outwardSpeed = (18 + distFromCenter * 42) * (0.35 + speedFactor * 1.45) * windMul

    splats.push({
      el,
      age: 0,
      life,
      x,
      y,
      vx: side * outwardSpeed,
      vy: -(6 + speedFactor * 22) * windMul,
      baseSize: size
    })
  }

  function applyWinterWorld() {
    try {
      if (game.world) {
        if (snowOn) {
          game.world.snow = 1
          game.world.road = [1.35, 1.4, 1.48]
          game.world.haze = [0.88, 0.93, 1.0]
          game.world.fog = set.whiteout
        } else {
          game.world.snow = 0
          game.world.road = [1, 1, 1]
          game.world.haze = [1, 1, 1]
          game.world.fog = 1
        }
      }
      if (typeof game.tune === 'function') {
        const activeGrip = gripOverride !== null ? gripOverride : set.grip
        game.tune({ grip: snowOn ? activeGrip : 1.4 })
      }
    } catch (_) {}

    if (flakes) {
      const targetCount = snowOn ? Math.max(0, Math.round(set.snowfall * gust)) : 0
      if (targetCount !== lastCount) {
        lastCount = targetCount
        flakes.count = targetCount
      }
      flakes.sway = 0.65 * (0.8 + 0.2 * gust)
    }

    if (!snowOn) {
      visorFog = 0
      fogBar.style.opacity = '0'
      clearSplats()
    }
    syncKeyHud()
  }

  function estimateSpeedKmh(dt) {
    try {
      if (game.bike && typeof game.bike.kmh === 'number' && !Number.isNaN(game.bike.kmh)) {
        return Math.abs(game.bike.kmh)
      }
      const obj = game.bike && game.bike.object
      if (!obj || !obj.position || dt <= 0) return 0
      if (!lastPos) {
        lastPos = obj.position.clone()
        return 0
      }
      const dist = obj.position.distanceTo(lastPos)
      lastPos.copy(obj.position)
      return (dist / dt) * 3.6
    } catch (_) {
      return 0
    }
  }

  function updateEffects(dt) {
    const safeDt = Math.min(Math.max(dt || 0.016, 0), 0.1)
    clock += safeDt
    gust = 1 + 0.2 * Math.sin(clock * 0.23) + 0.12 * Math.sin(clock * 0.61 + 2)

    if (!snowOn || !game.riding) {
      visorFog = 0
      fogBar.style.opacity = '0'
      clearSplats()
      syncKeyHud()
      return
    }

    const kmh = estimateSpeedKmh(safeDt)
    const stopped = kmh < 8
    const tuck = getTuckFactor()
    const snowRatio = Math.max(0.08, Math.min(2.0, set.snowfall / 3000))
    const rateScale = snowRatio * set.buildup

    if (stopped) {
      visorFog = Math.min(1, visorFog + safeDt * (0.20 + tuck * 0.08) * rateScale)
    } else {
      const clearRate = (0.45 + Math.min(1, kmh / 160) * 1.15) * (1.0 - tuck * 0.3)
      visorFog = Math.max(0, visorFog - safeDt * clearRate)
    }

    fogBar.style.opacity = String((visorFog * 0.88).toFixed(3))

    if (!stopped) {
      const postureSpawnMul = 1.0 - tuck * 0.55
      const spawnsPerSec = (2.2 + Math.min(1, kmh / 180) * 11) * rateScale * postureSpawnMul
      spawnTimer += safeDt * spawnsPerSec
      while (spawnTimer >= 1) {
        spawnTimer -= 1
        spawnSplat(kmh, tuck, snowRatio)
      }
    }

    for (let i = splats.length - 1; i >= 0; i--) {
      const s = splats[i]
      s.age += safeDt
      if (s.age >= s.life) {
        s.el.remove()
        splats.splice(i, 1)
        continue
      }
      const t = s.age / s.life
      const accel = 0.35 + t * 1.65
      s.x += s.vx * accel * safeDt
      s.y += s.vy * t * safeDt

      const stretchX = 1 + t * (1.8 + Math.min(2.5, kmh / 90))
      const stretchY = Math.max(0.45, 1 - t * 0.45)
      s.el.style.left = s.x + '%'
      s.el.style.top = s.y + '%'
      s.el.style.width = s.baseSize * stretchX + 'px'
      s.el.style.height = s.baseSize * stretchY + 'px'
      s.el.style.opacity = String((1 - t * t).toFixed(3))
    }
    syncKeyHud()
  }

  game.on('key', code => {
    if (code === set.toggleKey) {
      snowOn = !snowOn
      mod.save('snow_on', snowOn ? 1 : 0)
      applyWinterWorld()
      try { game.screen.say(snowOn ? 'Snow on' : 'Snow off', 1.8) } catch (_) {}
    } else if (code === set.gripKey) {
      const current = gripOverride !== null ? gripOverride : set.grip
      gripOverride = current < 1 ? 1.35 : 0.75
      applyWinterWorld()
      try { game.screen.say(gripOverride < 1 ? 'Ice grip' : 'Dry-ish grip', 1.2) } catch (_) {}
    } else if (code === set.hudKey) {
      hudVisible = !hudVisible
      mod.save('hud_visible', hudVisible ? 1 : 0)
      syncKeyHud()
      try { game.screen.say(hudVisible ? 'HUD shown' : 'HUD hidden', 1.2) } catch (_) {}
    }
  })

  game.on('start', () => {
    gripOverride = null
    lastPos = null
    applyWinterWorld()
    try { game.screen.say('K: toggle snow. J: grip. H: HUD.', 2.5) } catch (_) {}
  })

  game.on('step', dt => {
    updateEffects(dt)
  })

  game.on('before', dt => {
    applyWinterWorld()
    updateEffects(dt)
  })

  // ================= SNOW ON THE BIKE (added part) =================
  // Reads your snowOn, set and layer. Returns a function that cleans up.
  function addBikeSnow() {
    const THREE = game.three

    // ---- values shared by all parts
    const shared = {
      cover: { value: 0 },      // 0 = clean, 1 = full of snow
      white: { value: 0.8 },
      light: { value: 1 }       // darker at night
    }

    // Added AFTER the game's own shader: it only changes the colour of the bike.
    // No new objects are put into the world.
    const vertexAdd = `
      uniform float sn_scale;
      varying vec3 sn_place;    // place on the part, in metres
      varying vec3 sn_normal;
      void main() {
        sn_gameMain();
        sn_place = position * sn_scale;
        sn_normal = mat3(modelMatrix) * normal;
      }`

    const fragmentAdd = `
      uniform float sn_cover, sn_white, sn_light, sn_glass, sn_clear;
      varying vec3 sn_place;
      varying vec3 sn_normal;

      float sn_hash(vec3 p) {
        p = fract(p * 0.3183099 + 0.1);
        p *= 17.0;
        return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
      }
      float sn_noise(vec3 x) {
        vec3 i = floor(x), f = fract(x);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(sn_hash(i), sn_hash(i + vec3(1,0,0)), f.x),
                       mix(sn_hash(i + vec3(0,1,0)), sn_hash(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(sn_hash(i + vec3(0,0,1)), sn_hash(i + vec3(1,0,1)), f.x),
                       mix(sn_hash(i + vec3(0,1,1)), sn_hash(i + vec3(1,1,1)), f.x), f.y), f.z);
      }

      void main() {
        sn_gameMain();                       // the bike as the game draws it
        // Only on see-through materials alpha says what is visible. Solid parts
        // (the paint) may use it for something else, so it is left alone there.
        float seen = gl_FragColor.a;
        if (sn_clear > 0.5 && seen < 0.01) return;

        float up = clamp(normalize(sn_normal + vec3(0.0, 0.0001, 0.0)).y, 0.0, 1.0);
        float patches = sn_noise(sn_place * 28.0) * 0.65 + sn_noise(sn_place * 110.0) * 0.35;
        float grain = sn_noise(sn_place * 420.0);
        float snow = smoothstep(0.0, 0.35, sn_cover * (1.25 + up * 0.5) - patches);
        vec3 snowColour = (vec3(0.78, 0.83, 0.90) + 0.14 * grain) * sn_light;

        if (sn_glass > 0.5) {                // milky windshield
          float milk = sn_cover * sn_white;
          gl_FragColor.rgb = mix(gl_FragColor.rgb, snowColour, milk);
          gl_FragColor.a = mix(seen, max(seen, 0.55 + 0.25 * patches), milk);
        } else {
          gl_FragColor.rgb = mix(gl_FragColor.rgb, snowColour, snow * sn_white * (0.75 + 0.25 * up));
        }
      }`

    const changed = new Map()   // material -> how it was before
    const size = new THREE.Vector3()
    const MAIN = /void\s+main\s*\(\s*(void)?\s*\)/

    function isGlass(part, m) {
      return (m.transparent && m.opacity < 0.9) || m.transmission > 0 ||
        /shield|glass|visor/i.test(part.name + ' ' + m.name)
    }

    function paint(part, m) {
      if (m.isRawShaderMaterial || m.blending === THREE.AdditiveBlending) return
      const known = changed.get(m)
      if (known && m.onBeforeCompile === known.mine) return
      part.updateWorldMatrix(true, false)
      const own = {
        sn_cover: shared.cover,
        sn_white: shared.white, sn_light: shared.light,
        sn_scale: { value: part.getWorldScale(size).x || 1 },
        sn_glass: { value: isGlass(part, m) ? 1 : 0 },
        sn_clear: { value: m.transparent ? 1 : 0 }
      }
      const hook = m.onBeforeCompile
      const key = m.customProgramCacheKey
      const oldKey = key.call(m) + hook.toString()
      const entry = known || {
        hook, key,
        glass: own.sn_glass.value === 1,
        color: m.color && m.color.clone(),
        emissive: m.emissive && !m.emissiveMap ? m.emissive.clone() : null,
        strength: m.emissiveIntensity
      }
      changed.set(m, entry)

      m.onBeforeCompile = function (shader, renderer) {
        hook.call(this, shader, renderer)       // first the game's own light
        Object.assign(shader.uniforms, own)
        shader.vertexShader = shader.vertexShader.replace(MAIN, 'void sn_gameMain()') + vertexAdd
        shader.fragmentShader = shader.fragmentShader.replace(MAIN, 'void sn_gameMain()') + fragmentAdd
      }
      entry.mine = m.onBeforeCompile
      m.customProgramCacheKey = () => oldKey + '|snow'
      m.needsUpdate = true
    }

    // Second way, straight on the paint: change the colour values of the material
    const snowPaint = new THREE.Color(1.6, 1.7, 1.85)
    const snowGlow = new THREE.Color(0.32, 0.35, 0.4)
    const glow = new THREE.Color()

    function tintBike() {
      const amount = shared.cover.value * shared.white.value
      for (const [m, before] of changed) {
        if (before.glass || m.transparent) continue
        if (before.color) m.color.copy(before.color).lerp(snowPaint, amount)
        if (before.emissive) {
          // keep the strength at 1 while there is snow, so dark paint turns pale too
          glow.copy(before.emissive).multiplyScalar(before.strength)
          glow.lerp(snowGlow, amount * shared.light.value)
          m.emissive.copy(amount > 0 ? glow : before.emissive)
          m.emissiveIntensity = amount > 0 ? 1 : before.strength
        }
      }
    }

    function cleanBike() {
      for (const [m, before] of changed) {
        if (before.color) m.color.copy(before.color)
        if (before.emissive) {
          m.emissive.copy(before.emissive)
          m.emissiveIntensity = before.strength
        }
        m.onBeforeCompile = before.hook
        m.customProgramCacheKey = before.key
        m.needsUpdate = true
      }
      changed.clear()
    }

    // Small solid things right in front of the rider belong to the bike, too
    const eye = new THREE.Vector3()
    const ball = new THREE.Sphere()
    let near = []
    let frame = 0

    function findNear() {
      game.camera.getWorldPosition(eye)
      near = []
      game.scene.traverseVisible(part => {
        if (!part.isMesh || part.isSkinnedMesh || part.isInstancedMesh) return
        if (!part.geometry.boundingSphere) part.geometry.computeBoundingSphere()
        if (!part.geometry.boundingSphere) return
        ball.copy(part.geometry.boundingSphere).applyMatrix4(part.matrixWorld)
        if (ball.radius < 1.5 && ball.center.distanceTo(eye) < 1.8) near.push(part)
      })
    }

    function paintPart(part) {
      if (!part.isMesh || part.isSkinnedMesh || part.isInstancedMesh) return
      for (const m of [].concat(part.material)) paint(part, m)
    }

    function dressBike() {
      game.bike.object.traverse(paintPart)
      if (frame++ % 60 === 0) {
        findNear()
        near.forEach(paintPart)
      }
    }

    // For bug reports: a list of what is near the rider and what the game calls its paint
    let box = null

    function showInfo() {
      if (!set.info) {
        if (box) box.textContent = ''
        return
      }
      if (!box) {
        box = document.createElement('pre')
        box.style.cssText = 'position:absolute;left:8px;top:8px;margin:0;padding:6px;font:11px monospace;color:#fff;background:rgba(0,0,0,.75)'
        layer.appendChild(box)
      }
      if (frame % 60 !== 1) return
      const lines = new Set()
      for (const part of near) {
        let inBike = false
        for (let o = part; o; o = o.parent) if (o === game.bike.object) inBike = true
        for (const m of [].concat(part.material)) {
          const image = m.map && m.map.image
          lines.add([part.name || '?', m.name || '?', m.type, inBike ? 'bike' : 'scene',
            image ? image.width + 'x' + image.height : '-'].join(' | '))
        }
      }
      const names = []
      for (const [group, list] of Object.entries(game.deep)) {
        for (const [name] of list) {
          if (/paint|skin|livery|fairing|tank|cockpit/i.test(group + '.' + name)) names.push(group + '.' + name)
        }
      }
      box.textContent = 'snow ' + Math.round(shared.cover.value * 100) + '%\n' +
        [...lines].slice(0, 45).join('\n') + '\n\nPAINT NAMES: ' + (names.join(', ') || 'none')
    }

    game.on('step', dt => {
      if (!snowOn) return
      const kmh = game.bike.kmh
      const most = set.most / 100
      const least = Math.min(set.least / 100, most)
      let cover = shared.cover.value
      if (kmh < set.blow) cover += dt / set.seconds * most * (1 - 0.7 * kmh / set.blow)
      else cover -= dt * (kmh - set.blow) / 500
      shared.cover.value = Math.min(most, Math.max(least, cover))
    })

    game.on('camera', () => {
      dressBike()
      tintBike()
      showInfo()
    })

    game.on('before', () => {
      if (!snowOn) shared.cover.value = 0     // your snow key also cleans the bike
      shared.white.value = set.white / 100
      shared.light.value = game.world.time === 'night' ? 0.3 : 0.85
    })

    game.on('start', () => {
      shared.cover.value = Math.min(set.least, set.most) / 100
    })

    return cleanBike
  }

  const cleanBikeSnow = addBikeSnow()

  mod.onOff(() => {
    cleanBikeSnow()
    try {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    } catch (_) {}
    try { if (flakes && flakes.remove) flakes.remove() } catch (_) {}
    clearSplats()
    layer.remove()
  })

  applyWinterWorld()
}
