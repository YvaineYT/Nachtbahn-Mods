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
    info:      { name: 'Show info for bug reports', switch: true, value: false },
    spray:     { name: 'Snow spray behind vehicles', slider: [0, 2, 0.1], value: 1 },
    plows:     { name: 'Snow plows, percent of traffic', slider: [0, 30, 1], value: 8 },
    plowTurn:  { name: 'Turn the snow plow model (restart mod)', slider: [0, 270, 90], value: 0 }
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
      if (!part.isMesh || part.isSkinnedMesh || part.isInstancedMesh || part.userData.noSnow) return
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

  // ============= SNOW SPRAY BEHIND OTHER VEHICLES (added part) =============
  function addSnowSpray() {
    const THREE = game.three
    const time = { value: 0 }

    const vertexShader = `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        #include <logdepthbuf_vertex>
      }`

    const fragmentShader = `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform float time, strength, seed, pale;
      varying vec2 vUv;
      float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + 1.0), f.x), f.y);
      }
      void main() {
        #include <logdepthbuf_fragment>
        vec2 p = mat2(0.8, -0.6, 0.6, 0.8) * (vUv * vec2(5.0, 3.5)) + seed;
        float cloud = n(p + vec2(time * 3.0, -time * 1.7)) * 0.65 + n(p * 3.1 - vec2(time * 5.0, time * 2.0)) * 0.35;
        float shape = smoothstep(1.0, 0.2, length((vUv - vec2(0.5, 0.35)) * vec2(2.0, 1.55))) * smoothstep(0.0, 0.12, vUv.y);
        float grain = step(0.86, n(vUv * 90.0 + vec2(time * 11.0, time * 7.0) + seed));   // single flakes
        float a = shape * min(1.0, smoothstep(0.1, 0.95, cloud) + grain * 0.5) * strength;
        gl_FragColor = vec4(vec3(0.78, 0.83, 0.92) * pale, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`

    const sheet = new THREE.PlaneGeometry(1, 1)
    const sprays = []
    for (let i = 0; i < 12; i++) {
      const uniforms = { time, strength: { value: 0 }, pale: { value: 1 }, seed: { value: Math.random() * 50 } }
      const material = new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, transparent: true, depthWrite: false, side: THREE.DoubleSide })
      const group = new THREE.Group()
      const sheets = []
      for (let k = 0; k < 4; k++) {
        const mesh = new THREE.Mesh(sheet, material)
        mesh.frustumCulled = false
        mesh.userData.noSnow = true
        group.add(mesh)
        sheets.push(mesh)
      }
      sprays.push({ uniforms, sheets, on: game.road.put(group, { way: 0, side: 0, height: 0 }) })
    }

    // white veil while you ride inside a cloud
    const veil = document.createElement('div')
    veil.style.cssText = 'position:fixed;inset:0;pointer-events:none;background:rgb(225,233,245);opacity:0'
    layer.prepend(veil)

    let splatDue = 0

    game.on('before', dt => {
      time.value += Math.min(dt, 0.05)
      const here = game.bike.way
      const list = []
      if (snowOn && set.spray > 0) {
        for (const car of game.traffic.cars) list.push([car, 1])
        for (const car of game.traffic.oncoming) list.push([car, -1])
      }
      const near = list.filter(([c]) => c.s - here > -15 && c.s - here < 220).sort((a, b) => a[0].s - b[0].s)
      let inSpray = 0

      for (let i = 0; i < sprays.length; i++) {
        const s = sprays[i]
        if (i >= near.length) { s.on.shown = false; continue }
        const [car, dir] = near[i]
        const big = car.hw * 2 * (car.hl > 4 ? 1.35 : 1)
        const long = 4 + Math.min(16, Math.abs(car.v) * 0.3)
        s.on.shown = true
        s.on.way = car.s - dir * car.hl
        s.on.side = car.u
        const thrown = car.kind === 'snowplow' ? 0.8 : Math.min(0.6, Math.abs(car.v) / 55)
        s.uniforms.strength.value = Math.min(0.9, set.spray * thrown)
        s.uniforms.pale.value = game.world.time === 'night' ? 0.45 : 1
        s.sheets.forEach((m, k) => {
          const back = (k + 0.3) / 4
          const height = 0.8 + back * 1.6 + (car.hl > 4 ? 0.8 : 0)
          m.position.set(0, height / 2, dir * back * long)
          m.scale.set(big * (1 + back * 0.9), height, 1)
        })
        const gap = (car.s - here) * dir - car.hl
        if (dir > 0 && gap > 0 && gap < long * 2 && Math.abs(car.u - game.bike.side) < 3) {
          inSpray = Math.max(inSpray, 1 - gap / (long * 2))
        }
      }

      if (!game.riding) inSpray = 0
      veil.style.opacity = String(Math.min(0.25, inSpray * 0.18 * set.spray).toFixed(3))
      // more snow hits the visor inside the cloud (uses your splats)
      splatDue += Math.min(dt, 0.05) * inSpray * 18 * set.spray
      while (splatDue >= 1) {
        splatDue -= 1
        spawnSplat(game.bike.kmh, getTuckFactor(), 1)
      }
    })
  }

  addSnowSpray()

  // ================= SNOW PLOWS IN THE TRAFFIC (added part) =================
  function addSnowPlows() {
    const THREE = game.three
    const time = { value: 0 }
    const model = new THREE.Group()

    const paint = (color, more) => new THREE.MeshStandardMaterial({ color, roughness: 0.7, ...more })
    const orange = paint('#e8690b'), dark = paint('#17191c'), glass = paint('#243040', { roughness: 0.15 })
    const steel = paint('#8c9299', { metalness: 0.5, roughness: 0.45 }), white = paint('#e9eef5')
    const lamp = color => paint(color, { emissive: color, emissiveIntensity: 1.5 })
    const headlight = lamp('#fff2d0'), taillight = lamp('#c0120c')

    function part(geometry, material, x, y, z) {
      const mesh = new THREE.Mesh(geometry, material)
      mesh.position.set(x, y, z)
      mesh.userData.noSnow = true
      model.add(mesh)
      return mesh
    }
    const box = (w, h, l, material, x, y, z) => part(new THREE.BoxGeometry(w, h, l), material, x, y, z)

    // The front looks along +z. About 9 m long, the ground is at height 0.
    box(2.1, 0.35, 7.2, dark, 0, 0.9, -0.6)                // frame
    box(2.5, 1.7, 2.1, orange, 0, 1.95, 1.9)               // cab
    box(2.3, 0.75, 0.06, glass, 0, 2.35, 2.97)             // windscreen
    box(2.54, 0.65, 1.1, glass, 0, 2.35, 2.1)              // side windows
    box(2.55, 1.25, 4.4, orange, 0, 1.75, -2.0)            // salt box
    box(2.3, 0.35, 4.1, white, 0, 2.52, -2.0)              // salt and snow on top
    box(0.7, 0.35, 0.5, steel, 0, 0.85, -4.4)              // salt spreader
    for (const x of [-1.05, 1.05]) {
      box(0.35, 0.18, 0.06, headlight, x * 0.85, 1.35, 2.98)
      box(0.3, 0.18, 0.06, taillight, x, 1.25, -4.22)
      for (const z of [2.0, -1.7, -3.1]) {
        const wheel = part(new THREE.CylinderGeometry(0.55, 0.55, 0.45, 16), dark, x, 0.55, z)
        wheel.rotation.z = Math.PI / 2
      }
    }
    // red and white warning stripes on the back
    for (let i = 0; i < 6; i++) box(0.4, 0.5, 0.05, i % 2 ? white : taillight, -1 + i * 0.4, 1.75, -4.23)

    // the blade, turned so that the snow goes to the right side
    const blade = new THREE.Group()
    blade.position.set(0, 0, 4.0)
    blade.rotation.y = -0.38
    model.add(blade)
    for (const [material, w, h, l, y, z] of [[orange, 3.3, 1.0, 0.14, 0.75, 0], [steel, 3.35, 0.16, 0.2, 0.18, 0.04], [white, 3.3, 0.16, 0.5, 1.22, -0.1]]) {
      blade.add(box(w, h, l, material, 0, y, z))
    }
    box(0.25, 0.25, 1.0, dark, 0, 0.75, 3.4)               // blade arm

    // two flashing orange beacons (own shader, so they can blink)
    for (const [x, shift] of [[-0.85, 0], [0.85, 0.5]]) {
      const material = new THREE.ShaderMaterial({
        uniforms: { time, shift: { value: shift } },
        vertexShader: `
          #include <common>
          #include <logdepthbuf_pars_vertex>
          void main() {
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            #include <logdepthbuf_vertex>
          }`,
        fragmentShader: `
          #include <logdepthbuf_pars_fragment>
          uniform float time, shift;
          void main() {
            #include <logdepthbuf_fragment>
            float t = fract(time * 1.6 + shift);
            float on = step(t, 0.12) + step(0.2, t) * step(t, 0.32);
            gl_FragColor = vec4(mix(vec3(0.25, 0.09, 0.0), vec3(4.0, 1.7, 0.1), on), 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`
      })
      box(0.34, 0.22, 0.34, material, x, 2.92, 1.9)
    }

    // Your model snow_plow.glb (next to main.js) is used.
    // If it cannot be loaded, the simple truck built above drives instead.
    let plow = null
    const add = (file, turn) => Promise.resolve(game.add.vehicle({
      name: 'snowplow', model: file, length: 9, turn, share: set.plows, speed: [40, 60]
    }))
    add('snow_plow.glb', set.plowTurn)
      .catch(e => {
        game.screen.say('snow_plow.glb did not load: ' + e.message, 6)
        return add(model, 0)
      })
      .then(v => { plow = v })
      .catch(e => game.screen.say('Snow plow failed: ' + e.message, 6))

    game.on('before', dt => {
      time.value += Math.min(dt, 0.05)
      if (plow) plow.share = snowOn ? set.plows : 0     // no snow, no plows
    })
  }

  addSnowPlows()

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
