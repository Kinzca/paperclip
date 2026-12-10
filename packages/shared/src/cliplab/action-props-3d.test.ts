import { expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { ActionProps3D, CHARACTER_ACTIONS } from './action-props-3d.js'

it('builds ten depth-tested action assemblies, follows world transforms and releases every resource', () => {
  expect(CHARACTER_ACTIONS).toHaveLength(10)
  const body = new THREE.SphereGeometry(.5), bodyDispose = vi.spyOn(body, 'dispose')
  const props = new ActionProps3D(), parent = new THREE.Group(), character = new THREE.Group()
  parent.position.set(.1, .2, .3); parent.rotation.y = .3; parent.add(character)
  character.rotation.x = .2; character.scale.set(1.1, .9, 1.1)
  const geometry = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>()
  props.scene.traverse(object => {
    if (object instanceof THREE.Mesh) {
      geometry.add(object.geometry)
      const entries = Array.isArray(object.material) ? object.material : [object.material]
      entries.forEach(material => { expect(material.depthTest).toBe(true); materials.add(material) })
    }
  })
  const dispose = [...geometry, ...materials].map(resource => vi.spyOn(resource, 'dispose'))
  for (const { id } of CHARACTER_ACTIONS) {
    for (const t of [0, .3, .99, 1.17, 1.62, 1.71, 1.8, 3.2]) {
      props.update(id, t, { color: '#efaaaa', color2: '#aaccee' }, 1, character, body)
      expect(Object.values(props.groups).filter(group => group.visible)).toEqual([props.groups[id]])
      let meshCount = 0
      props.groups[id].traverse(object => { if (object instanceof THREE.Mesh) meshCount++ })
      expect(meshCount).toBeGreaterThan(2)
      expect(props.root.position.toArray()).toEqual([.1, .2, .3])
      expect(props.root.quaternion.angleTo(character.getWorldQuaternion(new THREE.Quaternion()))).toBeLessThan(1e-7)
      expect(props.root.scale.toArray()).toEqual(character.getWorldScale(new THREE.Vector3()).toArray())
    }
  }
  props.dispose(); props.dispose()
  expect(bodyDispose).not.toHaveBeenCalled()
  body.dispose()
  dispose.forEach(spy => expect(spy).toHaveBeenCalledOnce())
  expect(props.scene.children).toHaveLength(0)
})

it('keeps every new assembly inside the unchanged standard framing throughout its animation', () => {
  const props = new ActionProps3D(), character = new THREE.Group(), body = new THREE.SphereGeometry(.5)
  for (const { id } of CHARACTER_ACTIONS.slice(4)) {
    for (const height of [1, 1.12]) for (const t of [0, .3, .8, 1.8, 3.2, 8.7]) {
      props.update(id, t, { color: '#efaaaa', color2: '#aaccee' }, height, character, body)
      const bounds = new THREE.Box3().setFromObject(props.groups[id])
      expect(bounds.min.x, id).toBeGreaterThanOrEqual(-.82)
      expect(bounds.max.x, id).toBeLessThanOrEqual(.82)
      expect(bounds.min.y, id).toBeGreaterThanOrEqual(-.82)
      expect(bounds.max.y, id).toBeLessThanOrEqual(.82)
    }
  }
  props.dispose(); body.dispose()
})

it('syncs caller-owned occlusion geometry and rigidly seats headphones on each dome', () => {
  const props = new ActionProps3D(), character = new THREE.Group()
  const bodies = [new THREE.SphereGeometry(.5), new THREE.CapsuleGeometry(.5, 1)]
  const disposals = bodies.map(body => vi.spyOn(body, 'dispose'))
  for (const [i, body] of bodies.entries()) {
    for (const t of [0, .3, .99, 1.17, 1.62, 1.71, 1.8, 3.2]) {
      character.rotation.set(.12, Math.sin(t) * .7, .08)
      props.update('headphones', t, { color: '#efaaaa', color2: '#aaccee' }, i + 1, character, body)
      expect(props.bodyOccluder.geometry).toBe(body)
      expect(props.bodyOccluder.parent).toBe(props.root)
      expect(props.bodyOccluder.scale.toArray()).toEqual([.985, .985, .985])
      expect(props.bodyOccluder.material.colorWrite).toBe(false)
      expect(props.bodyOccluder.material.depthWrite).toBe(true)
      expect(props.bodyOccluder.renderOrder).toBe(-1)
      expect(props.groups.headphones.position.toArray()).toEqual([0, i * .5, 0])
      expect(props.groups.headphones.rotation.toArray().slice(0, 3)).toEqual([0, 0, 0])
    }
  }
  props.dispose()
  disposals.forEach(spy => expect(spy).not.toHaveBeenCalled())
  bodies.forEach(body => body.dispose())
})

it('keeps the pencil contact on the inner paper and turns the bolt only during torque pulls', () => {
  const props = new ActionProps3D(), character = new THREE.Group(), body = new THREE.SphereGeometry(.5)
  const update = (t: number) => props.update('debugging', t, { color: '#efaaaa', color2: '#aaccee' }, 1, character, body)
  const pivot = props.groups.debugging.getObjectByName('wrenchPivot')!
  const anchor = props.groups.debugging.getObjectByName('boltAnchor')!
  const nut = props.groups.debugging.getObjectByName('boltNut')!
  const slide = props.groups.debugging.getObjectByName('wrenchSlide')!
  update(0)
  expect(pivot.position.toArray()).toEqual(anchor.position.toArray())
  expect(pivot.rotation.z).toBeCloseTo(.62)
  expect(slide.position.x).toBe(0)
  update(.99)
  expect(pivot.rotation.z).toBeCloseTo(-.38)
  expect(nut.rotation.z).toBeCloseTo(-.38)
  update(1.17)
  expect(slide.position.x).toBeCloseTo(.075)
  update(1.62)
  expect(pivot.rotation.z).toBeCloseTo(.62)
  expect(nut.rotation.z).toBeCloseTo(-.38)
  update(1.8)
  expect(slide.position.x).toBeCloseTo(0)
  expect(nut.rotation.z).toBeCloseTo(-.38)
  for (const t of [0, .3, .8, 1.17, 1.71, 3.2]) {
    props.update('dispatching', t, { color: '#efaaaa', color2: '#aaccee' }, 1, character, body)
    const board = props.groups.dispatching
    expect(board.position.toArray()).toEqual([-.12, -.38, .56])
    expect(board.rotation.toArray().slice(0, 3)).toEqual([.22, -.46, .06])
    expect(board.getObjectByName('paper')!.position.z).toBe(-.016)
    expect(board.getObjectByName('boardBack')!.position.z).toBe(.018)
    expect(board.getObjectByName('pencil')!.position.z).toBe(-.026)
    update(t)
    const bounds = new THREE.Box3().setFromObject(props.groups.debugging)
    for (const axis of ['x', 'y', 'z'] as const) {
      expect(bounds.min[axis]).toBeGreaterThanOrEqual(-.75)
      expect(bounds.max[axis]).toBeLessThanOrEqual(.75)
    }
  }
  props.dispose(); body.dispose()
})
