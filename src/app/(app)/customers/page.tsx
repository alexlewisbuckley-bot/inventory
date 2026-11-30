import type { Metadata } from 'next'
import { requireAnyCapability } from '@/server/auth/session'
import { findCustomers } from '@/server/repositories/crm-repository'
import { assignableUsers } from '@/server/services/crm-service'
import { customerQuerySchema } from '@/lib/validation'
import { PageHeader } from '@/components/layout/PageHeader'
import { CustomerTable } from '@/components/crm/CustomerTable'
import { CustomerFormPanel } from '@/components/crm/CustomerFormPanel'
import { UnfiledDeals } from '@/components/crm/UnfiledDeals'
import { unfiledDeals } from '@/server/services/customer-book'
import { FilterBar } from '@/components/ui/DataList'
import { CONTACT_FIELDS, parseFilters, toSearchParams } from '@/lib/filters'
import { db } from '@/server/db/client'
import { brands, suppliers } from '@/server/db/schema'
import { asc, isNull } from 'drizzle-orm'
import { can, customerScope } from '@/lib/permissions'

export const metadata: Metadata = { title: 'Customers' }
export const dynamic = 'force-dynamic'

/** Query strings arrive as single values; the schema wants arrays. */
const list = (value: string | string[] | undefined): string[] | undefined => {
  if (!value) return undefined
  return Array.isArray(value) ? value : [value]
}

export default async function CustomersPage({ searchParams }: {
  searchParams: Record<string, string | string[] | undefined>
}) {
  const user = await requireAnyCapability('customer:read', 'customer:own')
  const scope = customerScope(user.role)

  const query = customerQuerySchema.parse({
    q: searchParams.q,
    tier: list(searchParams.tier),
    customerType: list(searchParams.customerType),
    status: list(searchParams.status),
    leadSource: list(searchParams.leadSource),
    ownerId: list(searchParams.ownerId),
    sort: searchParams.sort ?? 'name',
    dir: searchParams.dir ?? 'asc',
    page: searchParams.page ?? 1,
    perPage: searchParams.perPage ?? 25,
    f: parseFilters(toSearchParams(searchParams), CONTACT_FIELDS),
  })

  const [result, owners, brandRows, supplierRows, unfiled] = await Promise.all([
    // Scoped in SQL. A salesperson sees the clients they own and nothing
    // else, whatever the address bar asks for.
    findCustomers(query, scope === 'own' ? user.id : null),
    assignableUsers(),
    db.select({ id: brands.id, name: brands.name }).from(brands).orderBy(asc(brands.name)),
    db.select({ id: suppliers.id, name: suppliers.name }).from(suppliers)
      .where(isNull(suppliers.deletedAt)).orderBy(asc(suppliers.name)),
    /*
     * Two counts, not a list.
     *
     * The deals that name somebody who has no record. Counted on every
     * visit because it only goes one way — once they are filed the panel
     * is gone, and until they are, the book is not actually the book.
     */
    can(user.role, 'customer:create') ? unfiledDeals() : Promise.resolve(null),
  ])

  return (
    <>
      <PageHeader
        title="Customers"
        description="Who you sell to, what they have bought, and what they are waiting for."
        actions={can(user.role, 'customer:create')
          ? <CustomerFormPanel owners={owners} brands={brandRows} suppliers={supplierRows} triggerLabel="Add customer" />
          : undefined}
      />
      <FilterBar
        fields={CONTACT_FIELDS}
        placeholder="Search by name, company, email or phone…"
        options={{ users: owners.map((owner) => ({ value: owner.id, label: owner.name })) }}
      />
      {unfiled ? <UnfiledDeals sales={unfiled.sales} commissions={unfiled.commissions} /> : null}
      <CustomerTable result={result} canDelete={can(user.role, 'customer:delete')} />
    </>
  )
}
