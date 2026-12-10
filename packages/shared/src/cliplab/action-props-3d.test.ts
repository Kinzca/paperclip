import { expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { ActionProps3D, CHARACTER_ACTIONS } from './action-props-3d.js'

it('builds four depth-tested action assemblies, follows world transforms and releases every resource', () => {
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
    expect(props.groups[id].children.length).toBeGreaterThan(2)
    expect(props.root.position.toArray()).toEqual([.1, .2, .3])
    const before = JSON.stringify(props.groups[id].toJSON())
    props.update(id, 1.8, { color: '#efaaaa', color2: '#aaccee' }, 1, character)
    expect(JSON.stringify(props.groups[id].toJSON())).not.toBe(before)
  }
  props.dispose(); props.dispose()
  dispose.forEach(spy => expect(spy).toHaveBeenCalledOnce())
  expect(props.scene.children).toHaveLength(0)
})
