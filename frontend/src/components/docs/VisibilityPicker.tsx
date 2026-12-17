import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiClient } from '@/api/core/clients'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { docsHeaders, type VisibilityMode, type VisibilityRestriction } from './documentation'

interface VisibilityOptions {
  permissions: { id: number; path: string }[]
  permissionBranches?: { id: number; path: string }[]
  roles: { _id: string; name: string }[]
  users: { _id: string; firstName?: string; lastName?: string; role?: string }[]
  stations: { _id: string; stationName: string }[]
  permissionLeaf?: boolean
}

function Options<T extends string | number>({ label, items, selected, partial = [], onChange }: {
  label: string; items: { id: T; label: string }[]; selected: T[]; partial?: T[]; onChange: (ids: T[]) => void
}) {
  const [filter, setFilter] = useState('')
  const missing = selected.filter((id) => !items.some((item) => item.id === id))
  const visible = [...items, ...missing.map((id) => ({ id, label: `Unavailable (${id})` }))]
    .filter((item) => `${item.label} ${item.id}`.toLowerCase().includes(filter.trim().toLowerCase()))
  return (
    <fieldset className="min-w-0 space-y-1">
      <legend className="mb-1 text-sm font-medium">{label} <span className="text-muted-foreground">({selected.length + partial.length} selected)</span></legend>
      <Input type="search" aria-label={`Search ${label.toLowerCase()}`} placeholder={`Search ${label.toLowerCase()}…`}
        value={filter} onChange={(event) => setFilter(event.target.value)} />
      <div className="max-h-36 overflow-y-auto rounded-md border p-1">
        {!visible.length && <p className="p-2 text-sm text-muted-foreground">No matches.</p>}
        {visible.map((item) => (
          <label key={item.id} className="flex cursor-pointer items-start gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted">
            <input type="checkbox" className="mt-1" checked={selected.includes(item.id)}
              ref={(input) => { if (input) input.indeterminate = partial.includes(item.id) }}
              onChange={(event) => onChange(event.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))} />
            <span className="min-w-0 break-words">{item.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function SectionAudience({ options, audience, onChange }: {
  options: VisibilityOptions
  audience: NonNullable<VisibilityRestriction['audienceRestriction']>
  onChange: (audience: NonNullable<VisibilityRestriction['audienceRestriction']>) => void
}) {
  const legacyRoles = new Set(audience.roleIds ?? [])
  const named = audience.userIds ?? []
  const users = options.users
  const selected = audience.explicitUsers ? named : [...new Set([
    ...named,
    ...users.filter((user) => user.role && legacyRoles.has(user.role)).map((user) => user._id),
  ])]
  const roleIdsFor = (userIds: string[]) => [...new Set(users
    .filter((user) => userIds.includes(user._id) && user.role)
    .map((user) => user.role!))]
  const representedRoles = roleIdsFor(selected)
  const selectedRoles = representedRoles.filter((id) => users.every((user) => user.role !== id || selected.includes(user._id)))
  const partialRoles = representedRoles.filter((id) => !selectedRoles.includes(id))
  const inherits = !audience.explicitUsers && !legacyRoles.size && !named.length
  const selectUsers = (userIds: string[]) => onChange({ explicitUsers: true, userIds, roleIds: roleIdsFor(userIds) })

  function selectRoles(next: string[]) {
    const added = next.filter((id) => !selectedRoles.includes(id))
    const removed = selectedRoles.filter((id) => !next.includes(id))
    const removals = new Set(users.filter((user) => user.role && removed.includes(user.role)).map((user) => user._id))
    const additions = users.filter((user) => user.role && added.includes(user.role)).map((user) => user._id)
    selectUsers([...new Set([...selected.filter((id) => !removals.has(id)), ...additions])])
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <p className="text-sm text-muted-foreground">{inherits
          ? `Inheriting ${users.length} eligible users.`
          : `${selected.length} users selected for this section.`}</p>
        <div className="flex gap-1">
          <Button type="button" variant="ghost" size="sm" disabled={!users.length} onClick={() => selectUsers(users.map((user) => user._id))}>
            Select all users
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={inherits} onClick={() => onChange({})}>Inherit</Button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Options label="Roles" items={options.roles.map((role) => ({ id: role._id, label: role.name }))}
          selected={selectedRoles} partial={partialRoles} onChange={selectRoles} />
        <Options label="Users" items={users.map((user) => ({
          id: user._id, label: [user.firstName, user.lastName].filter(Boolean).join(' ') || user._id,
        }))} selected={selected} onChange={selectUsers} />
      </div>
    </div>
  )
}

export function VisibilityPicker({ mode, value, onChange, permission, parentStationIds, sectionId }: {
  mode: VisibilityMode
  value: VisibilityRestriction
  onChange: (value: VisibilityRestriction) => void
  permission: string
  parentStationIds?: string[]
  sectionId?: string
}) {
  const options = useQuery({
    queryKey: ['docs', 'visibility-options', permission, sectionId],
    queryFn: async ({ signal }) => (await apiClient.get<VisibilityOptions>('/documentation/visibility-options', {
      signal, headers: docsHeaders(permission),
      params: sectionId ? { sectionId } : undefined,
    })).data,
    staleTime: 60_000,
  })
  if (options.isLoading) return <p role="status" className="text-sm text-muted-foreground">Loading visibility options…</p>
  if (options.isError) return <p role="alert" className="text-sm text-destructive">{options.error.message}</p>
  if (!options.data) return null
  const audience = value.audienceRestriction ?? {}
  const allowed = parentStationIds ? new Set(parentStationIds) : undefined
  const stations = (options.data.stations ?? []).filter((station) => !allowed || allowed.has(station._id))
  const branches = options.data.permissionBranches ?? []
  const branchIds = new Set(branches.map(({ id }) => id))
  const selected = value.permissionIds ?? []
  const selectedBranches = selected.filter((id) => branchIds.has(id))
  const selectedPermissions = selected.filter((id) => !branchIds.has(id))
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        {mode === 'hubPermissions'
          ? 'Readers need any selected permission and must also meet the parent rules. Leave empty to inherit.'
          : sectionId
            ? 'Selecting a role adds its eligible users. Uncheck individual users to narrow the list.'
            : 'Select the roles that can read this document. Leave empty to inherit.'}
      </p>
      {mode === 'hubPermissions' ? <>
        {branches.length > 0 && <Options label="Whole branches"
          items={branches.map(({ id, path }) => ({ id, label: `Use ${path.replaceAll('.', ' › ')} branch` }))}
          selected={selectedBranches}
          onChange={(ids) => onChange({ ...value, permissionIds: [...ids, ...selectedPermissions] })} />}
        {options.data.permissionLeaf && <p className="text-sm text-muted-foreground">
          No child permissions are available in this branch. Leaf permissions inherit automatically.
        </p>}
        {(options.data.permissions.length > 0 || selectedPermissions.length > 0) && <Options label="Permissions"
        items={options.data.permissions.map(({ id, path }) => {
          const previous = value.permissionPaths?.[id]
          const label = previous && previous !== path && value.permissionIds?.includes(id)
            ? `Replaced permission · ${previous}` : path
          return { id, label: label.replaceAll('.', ' › ') }
        })}
        selected={selectedPermissions} onChange={(ids) => onChange({ ...value, permissionIds: [...selectedBranches, ...ids] })} />}
      </> : sectionId
        ? <SectionAudience options={options.data} audience={audience} onChange={(audienceRestriction) => onChange({ ...value, audienceRestriction })} />
        : <Options label="Roles" items={options.data.roles.map((role) => ({ id: role._id, label: role.name }))}
          selected={audience.roleIds ?? []} onChange={(roleIds) => onChange({ ...value, audienceRestriction: { roleIds } })} />}
      <div className="space-y-1 border-t pt-2">
        <p className="text-sm text-muted-foreground">
          Station access is required alongside the reader rules above. Leave empty to {allowed ? 'inherit the parent stations' : 'use all active stores'}.
        </p>
        <Options label="Stations" items={stations.map((station) => ({ id: station._id, label: station.stationName }))}
          selected={value.stationIds ?? []} onChange={(stationIds) => onChange({ ...value, stationIds })} />
      </div>
    </div>
  )
}

export function visibilityFields(mode: VisibilityMode, value: VisibilityRestriction, rolesOnly = false) {
  const stationIds = [...(value.stationIds ?? [])].sort()
  return mode === 'hubPermissions'
    ? { permissionIds: value.permissionIds ?? [], stationIds }
    : { audienceRestriction: rolesOnly ? { roleIds: value.audienceRestriction?.roleIds ?? [] } : value.audienceRestriction ?? {}, stationIds }
}
