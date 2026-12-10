import * as THREE from 'three'
import type { Character } from './model.js'

export type CharacterActionId = 'reading' | 'typing' | 'inspecting' | 'coffee'
export const CHARACTER_ACTIONS = [
  { id: 'reading', label: 'Reading', description: 'Looking through references.' },
  { id: 'typing', label: 'Typing', description: 'Writing the next little breakthrough.' },
  { id: 'inspecting', label: 'Inspecting', description: 'Keeping an eye on delegated work.' },
  { id: 'coffee', label: 'Coffee break', description: 'Taking a quiet coffee break.' },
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

  constructor() {
    this.groups = { reading: new THREE.Group(), typing: new THREE.Group(), inspecting: new THREE.Group(), coffee: new THREE.Group() }
    this.scene.add(new THREE.AmbientLight('#eef4ff', 2), this.root)
    const key = new THREE.DirectionalLight('#fff0d6', 3); key.position.set(-3, 4, 5)
    const rim = new THREE.DirectionalLight('#c4dcff', 2); rim.position.set(3, 2, -3)
    this.scene.add(key, rim)
    for (const [id, group] of Object.entries(this.groups)) { group.name = id; group.visible = false; this.root.add(group) }
    this.buildBook(); this.buildKeyboard(); this.buildMagnifier(); this.buildCoffee()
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
    this.scene.updateMatrixWorld(true)
  }
  dispose() {
    for (const geometry of this.geometries) geometry.dispose()
    for (const material of this.materials) material.dispose()
    this.geometries.clear(); this.materials.clear(); this.scene.clear()
  }
}
