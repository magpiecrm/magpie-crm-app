import { describe, expect, it } from 'vitest'
import { hashesFor, personHash, profileHash } from './suppressionHash'
import { contactSourceOf, fromProspectSearch, sharedWithHost } from './types'

const SECRET = 'test-secret'

describe("who a search result is, when they've no profile", () => {
  it("is their profile where there's one, as before", () => {
    const url = 'https://www.linkedin.com/in/Ann-Lee/?trk=x'
    expect(personHash(url, SECRET)).toBe(profileHash(url, SECRET))
  })

  it('is the page that names them, with their name: two people on one page are two people', () => {
    const page = 'https://find-and-update.company-information.service.gov.uk/company/01234567'
    const ann = personHash(`${page}#ann-lee`, SECRET)
    expect(ann).toMatch(/^[0-9a-f]{64}$/)
    expect(personHash(`${page}#bo-park`, SECRET)).not.toBe(ann)
    // The same person however the link is written.
    expect(personHash(`https://www.find-and-update.company-information.service.gov.uk/company/01234567/?x=1#Ann-Lee`, SECRET)).toBe(ann)
    expect(profileHash(`${page}#ann-lee`, SECRET)).toBeNull()
  })

  it('is nobody for a page with no name on the link', () => {
    expect(personHash('https://larkspur.example/about', SECRET)).toBeNull()
    expect(personHash('', SECRET)).toBeNull()
  })

  it("is one of the hashes an opt-out covers, beside their name at the company's domain", () => {
    const kinds = hashesFor({ profileUrl: 'https://register.example/company/1#ann-lee', firstName: 'Ann', lastName: 'Lee', domain: 'larkspur.example' }, SECRET).map((h) => h.kind)
    expect(kinds).toEqual(['profile', 'name_domain'])
  })
})

describe('the source a saved contact is given', () => {
  it("says where they were found when it wasn't a profile", () => {
    expect(contactSourceOf({ source: 'web' })).toBe('web')
    expect(contactSourceOf({ source: 'web', fromWebsite: true })).toBe('website')
    expect(contactSourceOf({ source: 'web', fromWebsite: true, origin: 'registry' })).toBe('registry')
    expect(contactSourceOf({ source: 'web', fromWebsite: true, origin: 'web' })).toBe('web_page')
  })

  it('counts as prospect search, and only profile people go to the shared database', () => {
    for (const s of ['socialfetch', 'web', 'website', 'registry', 'web_page']) expect(fromProspectSearch(s)).toBe(true)
    expect(fromProspectSearch('import')).toBe(false)
    expect(sharedWithHost('web')).toBe(true)
    for (const s of ['website', 'registry', 'web_page']) expect(sharedWithHost(s)).toBe(false)
  })
})
