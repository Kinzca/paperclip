import { expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { ActionProps3D, CHARACTER_ACTIONS } from './action-props-3d.js'

it('builds ten depth-tested action assemblies, follows world transforms and releases every resource', () => {
  expect(CHARACTER_ACTIONS).toHaveLength(10)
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
    props.update(id, .3, { color: '#efaaaa', color2: '#aaccee' }, 1, character)
    expect(Object.values(props.groups).filter(group => group.visible)).toEqual([props.groups[id]])
    let meshCount = 0
    props.groups[id].traverse(object => { if (object instanceof THREE.Mesh) meshCount++ })
    expect(meshCount).toBeGreaterThan(2)
    expect(props.root.position.toArray()).toEqual([.1, .2, .3])
    const before = JSON.stringify(props.groups[id].toJSON())
    props.update(id, 1.8, { color: '#efaaaa', color2: '#aaccee' }, 1, character)
    expect(JSON.stringify(props.groups[id].toJSON())).not.toBe(before)
  }
  props.dispose(); props.dispose()
  dispose.forEach(spy => expect(spy).toHaveBeenCalledOnce())
  expect(props.scene.children).toHaveLength(0)
})

 it('keeps every new assembly inside the unchanged standard framing throughout its animation', () => {
  const props = new ActionProps3D(), character = new THREE.Group()
  for (const { id } of CHARACTER_ACTIONS.slice(4)) {
    for (const height of [1, 1.12]) for (const t of [0, .3, .8, 1.8, 3.2, 8.7]) {
      props.update(id, t, { color: '#efaaaa', color2: '#aaccee' }, height, character)
      const bounds = new THREE.Box3().setFromObject(props.groups[id])
      expect(bounds.min.x, id).toBeGreaterThanOrEqual(-.82)
      expect(bounds.max.x, id).toBeLessThanOrEqual(.82)
      expect(bounds.min.y, id).toBeGreaterThanOrEqual(-.82)
      expect(bounds.max.y, id).toBeLessThanOrEqual(.82)
    }
  }
  props.dispose()
})
