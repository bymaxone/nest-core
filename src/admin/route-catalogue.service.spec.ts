/**
 * Unit tests for the route catalogue service and what it reads.
 *
 * Layer: unit.
 * Goal: prove the empty answer before preparation, the bound on what is held, the filters and the
 * refusal of a malformed query.
 * Mocks: none. Entries are plain objects.
 */
import { BYMAX_ADMIN_INVALID_QUERY } from './admin.errors'
import { resolveCoreAdminOptions } from './admin.options'
import { RouteCatalogueService } from './route-catalogue.service'
import { RouteCatalogueStore } from './route-catalogue.store'
import type { RouteCatalogueQuery, RouteEntry } from './route-catalogue.types'

function entry(
  method: RouteEntry['method'],
  path: string,
  tags: string[],
  summary: string | null = null
): RouteEntry {
  return {
    method,
    path,
    operationId: `${method}${path}`,
    summary,
    tags,
    isDeprecated: false,
    auth: { kind: 'public' },
    errorCodes: []
  }
}

const ENTRIES = [
  entry('GET', '/Billing', ['money'], 'List invoices'),
  entry('POST', '/billing', ['money', 'write'], 'Create'),
  entry('GET', '/users', ['people'])
]

function subject(routeCatalogue: object = { enabled: true }) {
  const store = new RouteCatalogueStore(
    resolveCoreAdminOptions({
      runtime: { service: { name: 'a', version: '1' } },
      routeCatalogue
    })
  )
  return { store, service: new RouteCatalogueService(store) }
}

describe('RouteCatalogueService, before preparation', () => {
  it('answers an empty, complete catalogue', () => {
    const { service } = subject()

    expect(service.listRoutes()).toStrictEqual({ routes: [], tags: [], isComplete: true })
    expect(service.describeConfig()).toStrictEqual({
      isEnabled: true,
      isPrepared: false,
      routeCount: 0,
      maxRoutes: 2000
    })
    expect(Object.isFrozen(service.describeConfig())).toBe(true)
  })

  it('reports the disabled default', () => {
    expect(subject({}).service.describeConfig().isEnabled).toBe(false)
  })
})

describe('RouteCatalogueService, held catalogue', () => {
  it('is incomplete when the projection left an operation out', () => {
    const { store, service } = subject()
    store.hold(ENTRIES, false)

    expect(service.listRoutes().isComplete).toBe(false)
  })

  it('lists every entry and every tag, frozen', () => {
    const { store, service } = subject()
    store.hold(ENTRIES)
    const catalogue = service.listRoutes()

    expect(catalogue.routes).toStrictEqual(ENTRIES)
    expect(catalogue.tags).toEqual(['money', 'people', 'write'])
    expect(catalogue.isComplete).toBe(true)
    expect(Object.isFrozen(catalogue)).toBe(true)
    expect(Object.isFrozen(catalogue.routes)).toBe(true)
    expect(Object.isFrozen(catalogue.tags)).toBe(true)
    expect(service.describeConfig()).toMatchObject({ isPrepared: true, routeCount: 3 })
  })

  it.each([
    [1, false, ['money']],
    [3, true, ['money', 'people', 'write']],
    [2, false, ['money', 'write']]
  ])('holds %i entries at most, complete %p', (maxRoutes, isComplete, tags) => {
    const { store, service } = subject({ enabled: true, maxRoutes })
    store.hold(ENTRIES)

    expect(service.listRoutes()).toStrictEqual({
      routes: ENTRIES.slice(0, maxRoutes),
      tags,
      isComplete
    })
    expect(service.describeConfig().routeCount).toBe(maxRoutes)
  })

  it.each<[RouteCatalogueQuery, number[]]>([
    [{ tag: 'write' }, [1]],
    [{ tag: 'wri' }, []],
    [{ method: 'GET' }, [0, 2]],
    [{ search: 'BILL' }, [0, 1]],
    [{ search: 'invoices' }, [0]],
    [{ search: 'nothing' }, []],
    [{ search: '' }, [0, 1, 2]],
    [{ tag: 'money', method: 'GET', search: 'bill' }, [0]]
  ])('filters by %j, keeping every tag', (query, kept) => {
    const { store, service } = subject()
    store.hold(ENTRIES)
    const catalogue = service.listRoutes(query)

    expect(catalogue.routes).toStrictEqual(kept.map((index) => ENTRIES[index]))
    expect(catalogue.tags).toEqual(['money', 'people', 'write'])
  })

  it('forgets on clear', () => {
    const { store, service } = subject()
    store.hold(ENTRIES)
    store.clear()

    expect(store.isPrepared).toBe(false)
    expect(service.listRoutes().routes).toEqual([])
  })

  it('ignores a filter inherited through the prototype', () => {
    const { store, service } = subject()
    store.hold(ENTRIES)
    const query = Object.create({ tag: 'x', method: 'PUT', search: 'x' }) as RouteCatalogueQuery

    expect(service.listRoutes(query).routes).toHaveLength(3)
  })

  it('accepts a text of 100 characters', () => {
    expect(subject().service.listRoutes({ search: 'a'.repeat(100) }).routes).toEqual([])
  })
})

describe('RouteCatalogueService, refusals', () => {
  it.each([
    ['tag', { tag: 7 }],
    ['tag', { tag: 'a'.repeat(101) }],
    ['search', { search: ['a'] }],
    ['search', { search: 'a'.repeat(101) }],
    ['method', { method: 'get' }],
    ['method', { method: 'CONNECT' }],
    ['query', null],
    ['query', 'tag'],
    ['query', []]
  ])('refuses %s of %j with 400', (parameter, query) => {
    let refused: unknown
    try {
      subject().service.listRoutes(query as RouteCatalogueQuery)
    } catch (error) {
      refused = error
    }

    expect(refused).toMatchObject({
      status: 400,
      response: { code: BYMAX_ADMIN_INVALID_QUERY, details: { parameter } }
    })
  })

  it('names the parameter and not its value', () => {
    expect(() => subject().service.listRoutes({ search: 'secret'.repeat(20) })).toThrow(
      /^search must be a string of at most 100 characters$/
    )
    expect(() => subject().service.listRoutes({ method: 'x' as 'GET' })).toThrow(
      /^method must be one of GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS, TRACE$/
    )
  })
})

describe('the refusal of a malformed query', () => {
  it('carries the published code', () => {
    expect(BYMAX_ADMIN_INVALID_QUERY).toBe('BYMAX_ADMIN_INVALID_QUERY')
  })

  it('says that the query itself must be an object', () => {
    expect(() => subject().service.listRoutes(null as unknown as RouteCatalogueQuery)).toThrow(
      /^query must be an object$/
    )
  })
})
