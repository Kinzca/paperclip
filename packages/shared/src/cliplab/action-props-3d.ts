import * as THREE from 'three'
import type { Character } from './model.js'

export type CharacterActionId = 'reading' | 'typing' | 'inspecting' | 'coffee' | 'dispatching' | 'debugging' | 'awaiting_boss' | 'celebrating' | 'brainstorming' | 'headphones'
export const CHARACTER_ACTIONS = [
  { id: 'reading', label: 'Reading', description: 'Looking through references.' },
  { id: 'typing', label: 'Typing', description: 'Writing the next little breakthrough.' },
  { id: 'inspecting', label: 'Inspecting', description: 'Keeping an eye on delegated work.' },
  { id: 'coffee', label: 'Coffee break', description: 'Taking a quiet coffee break.' },
  { id: 'dispatching', label: 'Dispatching', description: 'Checking off and assigning the next tasks.' },
  { id: 'debugging', label: 'Debugging', description: 'Tightening up bugs with a little wrench.' },
  { id: 'awaiting_boss', label: 'Awaiting approval', description: 'Holding up a sign for your decision.' },
  { id: 'celebrating', label: 'Celebrating', description: 'Raising a trophy for delivered work.' },
  { id: 'brainstorming', label: 'Brainstorming', description: 'Lighting up a new idea.' },
  { id: 'headphones', label: 'Headphones', description: 'Enjoying a little music break.' },
] as const

/** A separate lit pass keeps the character's depth-free toon fill behind the props. */
export class ActionProps3D {
  readonly scene = new THREE.Scene()
  readonly root = new THREE.Group()
  readonly groups: Record<CharacterActionId, THREE.Group>
  private geometries = new Set<THREE.BufferGeometry>()
  private materials = new Set<THREE.Material>()
  private pawMaterial = this.material('#f2a3bf', .45)
  private page = new THREE.Group()
  private keys: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>[] = []
  private typingPaws: THREE.Mesh[] = []
  private readingPaws: THREE.Mesh[] = []
  private steam: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>[] = []

  private pencil = new THREE.Group()
  private confetti: THREE.Mesh[] = []
  private bulbMaterial = this.material('#ffda65', .22)
  private rays: THREE.Mesh[] = []
  private thoughtfulPaw!: THREE.Mesh
  private headphoneAccent = this.material('#638eff', .3, .4)

  constructor() {
    this.groups = { reading: new THREE.Group(), typing: new THREE.Group(), inspecting: new THREE.Group(), coffee: new THREE.Group(), dispatching: new THREE.Group(), debugging: new THREE.Group(), awaiting_boss: new THREE.Group(), celebrating: new THREE.Group(), brainstorming: new THREE.Group(), headphones: new THREE.Group() }
    this.scene.add(new THREE.AmbientLight('#eef4ff', 2), this.root)
    const key = new THREE.DirectionalLight('#fff0d6', 3); key.position.set(-3, 4, 5)
    const rim = new THREE.DirectionalLight('#c4dcff', 2); rim.position.set(3, 2, -3)
    this.scene.add(key, rim)
    for (const [id, group] of Object.entries(this.groups)) { group.name = id; group.visible = false; this.root.add(group) }
    this.buildBook(); this.buildKeyboard(); this.buildMagnifier(); this.buildCoffee(); this.buildDispatching(); this.buildDebugging(); this.buildApproval(); this.buildCelebrating(); this.buildBrainstorming(); this.buildHeadphones()
  }
  private material(color: THREE.ColorRepresentation, roughness = .55, metalness = 0) {
    const material = new THREE.MeshStandardMaterial({ color, roughness, metalness })
    this.materials.add(material); return material
  }
  private mesh<G extends THREE.BufferGeometry>(parent: THREE.Object3D, geometry: G, material: THREE.MeshStandardMaterial, x = 0, y = 0, z = 0) {
    this.geometries.add(geometry)
    const mesh = new THREE.Mesh(geometry, material); mesh.position.set(x, y, z); parent.add(mesh); return mesh
  }
  private box(parent: THREE.Object3D, size: [number, number, number], material: THREE.MeshStandardMaterial, x = 0, y = 0, z = 0) {
    return this.mesh(parent, new THREE.BoxGeometry(...size), material, x, y, z)
  }
  private paw(parent: THREE.Object3D, x: number, y: number, z: number) {
    const paw = this.mesh(parent, new THREE.SphereGeometry(.11, 24, 16), this.pawMaterial, x, y, z)
    paw.name = 'paw'; paw.scale.set(1.05, .85, .9); return paw
  }
  private buildBook() {
    const book = this.groups.reading; book.rotation.x = .28
    const cover = this.material('#29345f', .4), paper = this.material('#fff1d5'), spine = this.material('#192342'), accent = this.material('#cdb57c', .4, .25)
    for (const side of [-1, 1]) {
      const leaf = new THREE.Group(); leaf.rotation.y = side * .34; book.add(leaf)
      this.box(leaf, [.41, .34, .035], cover, side * .205, 0, .025)
      this.box(leaf, [.38, .31, .055], paper, side * .205, .008, -.020)
      this.box(leaf, [.025, .31, .004], accent, side * .30, 0, .045)
      // Fine raised page edges remain geometry, including under cursor rotation.
      for (let i = 0; i < 4; i++) this.box(leaf, [.36, .003, .002], spine, side * .205, -.09 + i * .055, -.049)
    }
    this.mesh(book, new THREE.CylinderGeometry(.035, .035, .35, 20), spine, 0, 0, .032)
    book.add(this.page); this.page.position.z = -.055
    this.box(this.page, [.37, .30, .006], paper, .185)
    this.readingPaws = [-1, 1].map(side => this.paw(book, side * .37, -.09, .045))
  }
  private buildKeyboard() {
    const keyboard = this.groups.typing; keyboard.rotation.x = .28
    this.box(keyboard, [.78, .06, .30], this.material('#273445', .35), 0, 0, 0)
    const trim = this.material('#7892ac', .35)
    this.box(keyboard, [.75, .012, .012], trim, 0, .03, -.14)
    for (let row = 0; row < 3; row++) for (let col = 0; col < 9; col++) {
      const material = this.material('#aebed1', .4); material.emissive.set('#60bdda')
      this.keys.push(this.box(keyboard, [.062, .025, .057], material, (col - 4) * .078, .043, (row - 1) * .082))
    }
    this.typingPaws = [-1, 1].map(side => {
      const paw = this.paw(keyboard, side * .22, .11, .02)
      paw.scale.multiplyScalar(.85); return paw
    })
  }
  private buildMagnifier() {
    const glass = this.groups.inspecting
    this.mesh(glass, new THREE.TorusGeometry(.21, .036, 16, 48), this.material('#d8c398', .22, .8))
    const lens = this.material('#a9ddf7', .12); lens.transparent = true; lens.opacity = .28; lens.depthWrite = false
    this.mesh(glass, new THREE.SphereGeometry(.195, 32, 20), lens).scale.z = .12
    const handle = this.mesh(glass, new THREE.CylinderGeometry(.045, .055, .3, 24), this.material('#344150', .4), .2, -.26)
    handle.rotation.z = .65
    this.paw(glass, .22, -.28, .06)
    const glint = this.mesh(glass, new THREE.TorusGeometry(.16, .009, 8, 24, .8), this.material('#ffffff', .12), 0, 0, .035)
    glint.rotation.z = .8
  }
  private buildCoffee() {
    const mug = this.groups.coffee, ceramic = this.material('#fff0d9', .25)
    // Open cylinder, inner wall and recessed drink: the front rim occludes the interior.
    const wall = this.mesh(mug, new THREE.CylinderGeometry(.16, .135, .27, 40, 1, true), ceramic)
    wall.material.side = THREE.DoubleSide
    this.mesh(mug, new THREE.CylinderGeometry(.134, .134, .012, 40), ceramic, 0, -.13)
    const rim = this.mesh(mug, new THREE.TorusGeometry(.153, .012, 12, 48), ceramic, 0, .135); rim.rotation.x = Math.PI / 2
    this.mesh(mug, new THREE.CylinderGeometry(.142, .142, .008, 40), this.material('#482b20', .25), 0, .108)
    this.mesh(mug, new THREE.TorusGeometry(.095, .028, 16, 32), ceramic, .18, .005)
    this.paw(mug, -.15, -.03, .09); this.paw(mug, .20, -.04, .07)
    for (let i = 0; i < 3; i++) {
      const material = this.material('#ffffff'); material.transparent = true; material.depthWrite = false
      this.steam.push(this.mesh(mug, new THREE.SphereGeometry(.045, 16, 12), material))
    }
  }
  private buildDispatching() {
    const board = this.groups.dispatching
    board.rotation.set(.24, 0, -.08)
    const dark = this.material('#354252'), silver = this.material('#d5dce2', .24, .78)
    this.box(board, [.42, .50, .032], this.material('#9c7653'))
    this.box(board, [.37, .43, .008], this.material('#fff3d7'), 0, -.015, .022)
    this.box(board, [.16, .055, .025], silver, 0, .23, .04)
    this.box(board, [.19, .018, .025], silver, 0, .20, .05)
    for (let i = 0; i < 3; i++) this.box(board, [.23, .014, .008], dark, .025, .11 - i * .105, .032)
    const green = this.material('#52b787')
    for (let i = 0; i < 2; i++) {
      this.box(board, [.035, .013, .01], green, -.14, .11 - i * .105, .034).rotation.z = -.65
      this.box(board, [.055, .013, .01], green, -.115, .12 - i * .105, .034).rotation.z = .85
    }
    this.paw(board, -.23, -.06, .06)
    board.add(this.pencil); this.pencil.position.set(.18, -.04, .12); this.pencil.rotation.z = -.7
    this.paw(this.pencil, 0, 0, 0).scale.multiplyScalar(.8)
    this.mesh(this.pencil, new THREE.CylinderGeometry(.018, .018, .27, 12), this.material('#efbe48'), 0, .09, .055)
    this.mesh(this.pencil, new THREE.ConeGeometry(.018, .06, 12), dark, 0, -.075, .055).rotation.z = Math.PI
  }
  private buildDebugging() {
    const wrench = this.groups.debugging, metal = this.material('#c7d4de', .24, .78)
    this.box(wrench, [.065, .30, .04], metal)
    this.mesh(wrench, new THREE.TorusGeometry(.095, .032, 12, 32, Math.PI * 1.5), metal, 0, .22).rotation.z = -.25 * Math.PI
    this.mesh(wrench, new THREE.CylinderGeometry(.055, .055, .04, 20), metal, 0, .12).rotation.x = Math.PI / 2
    this.mesh(wrench, new THREE.CylinderGeometry(.045, .045, .045, 6), metal, .13, -.13).rotation.x = Math.PI / 2
    this.paw(wrench, 0, -.10, .045)
  }
  private buildApproval() {
    const sign = this.groups.awaiting_boss, gold = this.material('#e6ad3e', .38, .3), dark = this.material('#594326')
    this.mesh(sign, new THREE.CylinderGeometry(.023, .023, .28, 16), gold, 0, -.22)
    // Layered rounded trim gives the miniature sign a soft bevel silhouette.
    const shape = new THREE.Shape()
    shape.moveTo(-.15, -.17); shape.lineTo(.15, -.17); shape.quadraticCurveTo(.19, -.17, .19, -.13)
    shape.lineTo(.19, .13); shape.quadraticCurveTo(.19, .17, .15, .17)
    shape.lineTo(-.15, .17); shape.quadraticCurveTo(-.19, .17, -.19, .13)
    shape.lineTo(-.19, -.13); shape.quadraticCurveTo(-.19, -.17, -.15, -.17)
    this.mesh(sign, new THREE.ExtrudeGeometry(shape, { depth: .025, bevelEnabled: true, bevelSize: .008, bevelThickness: .008, bevelSegments: 2, steps: 1 }), dark)
    this.box(sign, [.34, .29, .045], gold, 0, 0, .018)
    this.box(sign, [.045, .14, .018], dark, 0, .035, .052)
    this.mesh(sign, new THREE.SphereGeometry(.027, 16, 12), dark, 0, -.085, .055)
    this.paw(sign, 0, -.27, .04)
  }
  private buildCelebrating() {
    const trophy = this.groups.celebrating, gold = this.material('#efc34b', .2, .8)
    this.mesh(trophy, new THREE.CylinderGeometry(.13, .065, .18, 32), gold, 0, .10)
    for (const side of [-1, 1]) this.mesh(trophy, new THREE.TorusGeometry(.085, .018, 12, 24, Math.PI * 1.5), gold, side * .12, .10).rotation.z = side < 0 ? Math.PI * .25 : -Math.PI * .75
    this.mesh(trophy, new THREE.CylinderGeometry(.028, .04, .12, 20), gold, 0, -.05)
    this.box(trophy, [.23, .065, .14], this.material('#513c31'), 0, -.14)
    this.paw(trophy, .03, -.20, .07)
    for (const [i, color] of ['#f18082', '#78c7eb', '#efc34b', '#80d4ae', '#a794e8', '#f18082'].entries()) {
      const piece = this.mesh(trophy, i % 2 ? new THREE.OctahedronGeometry(.025) : new THREE.BoxGeometry(.045, .025, .012), this.material(color))
      piece.name = 'confetti'; this.confetti.push(piece)
    }
  }
  private buildBrainstorming() {
    const thought = this.groups.brainstorming, bulb = new THREE.Group(); bulb.position.set(.44, .34, .34); thought.add(bulb)
    this.bulbMaterial.transparent = true; this.bulbMaterial.opacity = .85; this.bulbMaterial.emissive.set('#ffc34d')
    this.mesh(bulb, new THREE.SphereGeometry(.105, 24, 20), this.bulbMaterial, 0, .04)
    this.mesh(bulb, new THREE.CylinderGeometry(.075, .045, .10, 24), this.bulbMaterial, 0, -.045)
    const metal = this.material('#8995a4', .3, .75)
    this.mesh(bulb, new THREE.CylinderGeometry(.047, .04, .075, 24), metal, 0, -.12)
    for (let i = 0; i < 3; i++) this.mesh(bulb, new THREE.TorusGeometry(.046, .006, 8, 24), metal, 0, -.095 - i * .022).rotation.x = Math.PI / 2
    for (let i = 0; i < 3; i++) {
      const angle = i * Math.PI * 2 / 3
      const ray = this.box(bulb, [.016, .065, .016], this.bulbMaterial, Math.sin(angle) * .17, .04 + Math.cos(angle) * .17)
      ray.rotation.z = -angle; this.rays.push(ray)
    }
    this.thoughtfulPaw = this.paw(thought, -.18, -.34, .52)
  }
  private buildHeadphones() {
    const headphones = this.groups.headphones, slate = this.material('#344354', .7), cushion = this.material('#202d3b', .9)
    this.mesh(headphones, new THREE.TorusGeometry(.54, .048, 12, 48, Math.PI), slate, 0, .04, .0)
    this.headphoneAccent.emissive.set('#597bff')
    for (const side of [-1, 1]) {
      const cup = new THREE.Group(); cup.position.set(side * .53, .02, .04); cup.rotation.z = Math.PI / 2; headphones.add(cup)
      this.mesh(cup, new THREE.CylinderGeometry(.135, .135, .095, 24), cushion)
      this.mesh(cup, new THREE.CylinderGeometry(.12, .12, .065, 24), slate, 0, -side * .065)
      this.mesh(cup, new THREE.TorusGeometry(.095, .012, 12, 32), this.headphoneAccent, 0, -side * .10).rotation.x = Math.PI / 2
    }
  }
  update(action: CharacterActionId, elapsed: number, character: Pick<Character, 'color' | 'color2'>, bodyHeight: number, characterRoot: THREE.Object3D) {
    characterRoot.updateWorldMatrix(true, false)
    characterRoot.matrixWorld.decompose(this.root.position, this.root.quaternion, this.root.scale)
    this.pawMaterial.color.set(character.color).lerp(new THREE.Color(character.color2), .3)
    for (const [id, group] of Object.entries(this.groups)) group.visible = id === action
    const t = elapsed, offset = -(bodyHeight - 1) * .25
    const book = this.groups.reading; book.position.set(0, -.36 + offset, .56)
    const phase = (t % 2.6) / 2.6, turn = THREE.MathUtils.smoothstep(phase, .25, .8)
    this.page.rotation.y = .34 + turn * (Math.PI - .68)
    this.page.position.y = Math.sin(turn * Math.PI) * .055
    this.readingPaws.forEach((paw, i) => { paw.position.y = -.09 + Math.sin(t * 2 + i * .3) * .012 })
    this.groups.typing.position.set(0, -.52 + offset, .54)
    this.keys.forEach((key, i) => {
      const press = Math.max(0, Math.sin(t * 13 - i * 1.7)) ** 12
      key.position.y = .043 - press * .018; key.material.emissiveIntensity = press * .65
    })
    this.typingPaws.forEach((paw, i) => { paw.position.y = .11 + Math.sin(t * 13 + i * Math.PI) * .035; paw.position.x = (i ? 1 : -1) * .22 + Math.sin(t * 3 + i) * .045 })
    const glass = this.groups.inspecting; glass.position.set(.02 + Math.sin(t * 1.7) * .26, -.14 + offset, .66 + Math.cos(t * 1.7) * .035)
    glass.rotation.set(.08 * Math.cos(t), .18 * Math.sin(t * 1.7), .14 * Math.sin(t * 1.7))
    const mug = this.groups.coffee; mug.position.set(.22, -.28 + offset + Math.sin(t * 1.6) * .018, .62)
    mug.rotation.set(.18 + .08 * Math.sin(t * 1.2), .08 * Math.sin(t), -.12 * Math.max(0, Math.sin(t * .7)) ** 6)
    this.steam.forEach((puff, i) => {
      const life = (t / 2.4 + i / 3) % 1
      puff.position.set(Math.sin(t * 2 + i) * .035, .18 + life * .32, 0)
      puff.scale.setScalar(.6 + life * 1.3); puff.material.opacity = Math.sin(life * Math.PI) * .24
    })
    const board = this.groups.dispatching; board.position.set(0, -.40 + offset, .56)
    this.pencil.position.set(.13 + Math.sin(t * 5) * .055, -.025 + Math.sin(t * 10) * .025, .12)
    this.pencil.rotation.z = -.7 + Math.sin(t * 5) * .14
    const wrench = this.groups.debugging; wrench.position.set(.12 + Math.sin(t * 6) * .012, -.34 + offset, .58)
    wrench.rotation.z = -.3 + Math.sin(t * 6) * .38
    const sign = this.groups.awaiting_boss; sign.position.set(.26, -.22 + offset + Math.sin(t * 3) * .018, .58); sign.rotation.z = Math.sin(t * 2.5) * .10
    const trophy = this.groups.celebrating; trophy.position.set(.24, -.24 + offset + Math.sin(t * 5) * .025, .58)
    trophy.rotation.z = Math.sin(t * 4) * .05
    this.confetti.forEach((piece, i) => {
      const life = (t * .65 + i / 6) % 1
      piece.position.set(-.74 + i * .20 + Math.sin(t * 3 + i) * .025, .12 + Math.sin(life * Math.PI) * .62, -.20 + Math.cos(t + i) * .08)
      piece.rotation.set(t * 3 + i, t * 4 + i, t * 2)
    })
    this.groups.brainstorming.position.y = offset
    this.bulbMaterial.emissiveIntensity = .5 + .35 * Math.sin(t * 3)
    this.rays.forEach((ray, i) => ray.scale.setScalar(.85 + .15 * Math.sin(t * 3 + i)))
    this.thoughtfulPaw.position.y = -.34 + Math.sin(t * 2) * .012
    this.groups.headphones.rotation.z = Math.sin(t * 2.6) * .025
    this.groups.headphones.position.y = offset
    this.headphoneAccent.emissiveIntensity = .35 + .25 * Math.sin(t * 4)
    this.scene.updateMatrixWorld(true)
  }
  dispose() {
    for (const geometry of this.geometries) geometry.dispose()
    for (const material of this.materials) material.dispose()
    this.geometries.clear(); this.materials.clear(); this.scene.clear()
  }
}
