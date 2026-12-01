import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, RefreshCw, Trash2 } from 'lucide-react'
import { checkAuthFn, createUserFn, deleteUserFn, getUsersFn, inviteUserFn, signInOptionsFn, teamInvitesFn } from '../../../server/functions'
import { queryKeys } from '../../../queryKeys'
import { Badge } from '../../../components/ui/Badge'
import { Button } from '../../../components/ui/Button'
import { CopyBlock } from '../../../components/ui/CopyBlock'
import { Field, FieldGrid, INPUT_CLASS } from '../../../components/ui/Field'
import { Notice } from '../../../components/ui/Notice'
import { ChangePasswordForm } from './ChangePasswordForm'
import { SettingsActions, SettingsBlock, SettingsEmpty, SettingsList, SettingsPanel, SettingsRow } from './SettingsBlock'
import { confirmDialog } from '../../../components/ui/confirm'

/** Settings → Team and login: who can sign in, and (where passwords are used) your own. */
export function TeamTab() {
  const queryClient = useQueryClient()
  // Cached with the settings menu's status, so a page opened before shows at once instead of loading again.
  const team = useQuery({ queryKey: queryKeys.settings.team(), queryFn: () => getUsersFn() })
  const { data: account } = useQuery({ queryKey: queryKeys.account(), queryFn: () => checkAuthFn(), staleTime: 5 * 60_000 })
  // False when PASSWORD_LOGIN=off: the hosting provider runs sign-in. Unknown until loaded, so neither version shows and then swaps.
  const { data: signIn } = useQuery({ queryKey: queryKeys.settings.signInOptions(), queryFn: () => signInOptionsFn(), staleTime: Infinity })
  // Where the host runs sign-in: whether it lets people be invited from here, and how many (server/team.ts).
  const hosted = signIn ? !signIn.passwordLogin : false
  const { data: invites } = useQuery({ queryKey: queryKeys.settings.teamInvites(), queryFn: () => teamInvitesFn(), enabled: hosted, staleTime: 5 * 60_000 })
  const users: any[] = (team.data?.success && team.data.users) || []
  const currentUserEmail = account?.isAuthenticated ? account.email : null
  const loadError = team.error ? team.error.message || 'Failed to load users' : team.data && !team.data.success ? team.data.error || 'Failed to load users' : null
  const [userError, setUserError] = useState<string | null>(null)
  const [userSuccess, setUserSuccess] = useState<string | null>(null)
  const [newUserEmail, setNewUserEmail] = useState('')
  const [newUserPassword, setNewUserPassword] = useState('')
  const [isAddingUser, setIsAddingUser] = useState(false)
  const [inviteEmail, setInviteEmail] = useState('')
  const [isInviting, setIsInviting] = useState(false)
  /** The person just invited, named until the page is left. `link` is for a host that only gives it at an invite. */
  const [invited, setInvited] = useState<{ email: string; link: string } | null>(null)
  /** Where everyone here signs in: kept on the page, since nothing is emailed and it has to be sent by hand. */
  const signInLink = invites?.link ?? invited?.link

  const fetchUsers = () => queryClient.invalidateQueries({ queryKey: queryKeys.settings.team() })

  // --- User Handlers ---
  const showUserSuccess = (msg: string) => {
    setUserSuccess(msg)
    setTimeout(() => setUserSuccess(null), 3500)
  }

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newUserEmail.trim() || !newUserPassword.trim()) return
    setIsAddingUser(true)
    setUserError(null)
    try {
      const res = await createUserFn({ data: { email: newUserEmail.trim(), password: newUserPassword.trim() } })
      if (res.success) {
        setNewUserEmail('')
        setNewUserPassword('')
        await fetchUsers()
        showUserSuccess('Added. They can sign in now.')
      } else {
        setUserError(res.error || 'Failed to add user')
      }
    } catch (e: any) {
      setUserError(e.message || 'Failed to add user')
    } finally {
      setIsAddingUser(false)
    }
  }

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault()
    const email = inviteEmail.trim()
    if (!email) return
    setIsInviting(true)
    setUserError(null)
    try {
      const res = await inviteUserFn({ data: { email } })
      if (res.success) {
        setInviteEmail('')
        setInvited({ email: email.toLowerCase(), link: res.link })
        await fetchUsers()
      } else {
        setUserError(res.error)
        // Refused for the limit or as already here means this page was behind: show who's here now.
        await fetchUsers()
      }
    } catch (e: any) {
      setUserError(e.message || "They couldn't be added")
    } finally {
      setIsInviting(false)
    }
  }

  const handleDeleteUser = async (email: string) => {
    if (!(await confirmDialog({ title: `Remove ${email}?`, message: "They won't be able to sign in to this workspace any more.", confirmLabel: 'Remove', tone: 'danger' }))) return
    setUserError(null)
    try {
      const res = await deleteUserFn({ data: { email } })
      if (res.success) {
        if (invited?.email === email.toLowerCase()) setInvited(null)
        await fetchUsers()
        showUserSuccess('Removed.')
      } else {
        setUserError(res.error || 'Failed to delete user')
      }
    } catch (e: any) {
      setUserError(e.message || 'Failed to delete user')
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {userSuccess && <Notice level="success">{userSuccess}</Notice>}
      {(userError || loadError) && <Notice level="error">{userError || loadError}</Notice>}

      <SettingsPanel>
        <SettingsBlock
          title="People"
          description={
            invites?.available && users.length > 0
              ? `Everyone here has full access to this workspace. ${users.length} of ${invites.max} people.`
              : 'Everyone here has full access to this workspace.'
          }
        >
          {team.isLoading ? (
            <SettingsEmpty>
              <RefreshCw className="mr-2 inline h-4 w-4 animate-spin text-accent" />
              Loading…
            </SettingsEmpty>
          ) : users.length === 0 ? (
            <SettingsEmpty>Nobody yet.</SettingsEmpty>
          ) : (
            <SettingsList>
              {users.map((user) => {
                const isSelf = currentUserEmail?.toLowerCase() === user.email.toLowerCase()
                // The host's owner signs in and pays there: removed here, they couldn't get back in by themselves.
                const isOwner = Boolean(invites?.owner) && invites?.owner === user.email.toLowerCase()
                const locked = isSelf || isOwner || users.length <= 1
                return (
                  <SettingsRow
                    key={user.email}
                    icon={
                      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-accent/10 text-xs font-semibold uppercase text-accent" aria-hidden>
                        {user.email[0]}
                      </span>
                    }
                    title={user.email}
                    detail={isSelf ? "That's you, so you can't remove yourself here." : undefined}
                    badge={
                      isSelf || isOwner ? (
                        <span className="flex items-center gap-1.5">
                          {isOwner && <Badge>Owner</Badge>}
                          {isSelf && <Badge>You</Badge>}
                        </span>
                      ) : undefined
                    }
                    // Removing isn't offered at all where it can't be done, rather than shown greyed out.
                    actions={
                      !locked && (
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => handleDeleteUser(user.email)}
                          aria-label={`Remove ${user.email}`}
                          title="Remove"
                          className="hover:!bg-destructive/10 hover:!text-destructive"
                          leftIcon={<Trash2 className="h-4 w-4" />}
                        />
                      )
                    }
                  />
                )
              })}
            </SettingsList>
          )}
        </SettingsBlock>

        {!signIn || (hosted && !invites) ? null : hosted && invites?.available ? (
          <SettingsBlock title="Invite someone" description="They sign in with their own email address, at the link you send them.">
            {invited && (
              <div className="mb-4">
                <Notice level="success">
                  <span className="[overflow-wrap:anywhere]">{invited.email} can sign in now. Send them the sign-in link below: nothing is emailed to them from here.</span>
                </Notice>
              </div>
            )}
            {users.length >= invites.max ? (
              <Notice>This workspace can have up to {invites.max} people. Remove someone to invite another.</Notice>
            ) : (
              <form onSubmit={handleInvite} className="flex flex-col gap-3">
                <FieldGrid>
                  <Field label="Email">
                    <input
                      type="email"
                      required
                      maxLength={254}
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="name@yourcompany.com"
                      disabled={isInviting}
                      className={INPUT_CLASS}
                    />
                  </Field>
                </FieldGrid>
                <SettingsActions>
                  <Button type="submit" isLoading={isInviting} leftIcon={<Plus className="h-4 w-4" />}>
                    Invite
                  </Button>
                </SettingsActions>
              </form>
            )}
            {signInLink && (
              <div className="mt-4">
                <CopyBlock inline wrap value={signInLink} label="Sign-in link, the same for everyone here" copyLabel="Copy link" />
              </div>
            )}
          </SettingsBlock>
        ) : hosted ? (
          <SettingsBlock title="Sign-in">
            <Notice>Sign-in is run by your hosting provider, so passwords and new people are managed there, not here.</Notice>
          </SettingsBlock>
        ) : (
          <>
            <SettingsBlock title="Add someone" description="They sign in with this email and password.">
              <form onSubmit={handleAddUser} className="flex flex-col gap-3">
                <FieldGrid>
                  <Field label="Email">
                    <input
                      type="email"
                      required
                      value={newUserEmail}
                      onChange={(e) => setNewUserEmail(e.target.value)}
                      placeholder="name@yourcompany.com"
                      disabled={isAddingUser}
                      className={INPUT_CLASS}
                    />
                  </Field>
                  <Field label="Password" hint="At least 6 characters.">
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={newUserPassword}
                      onChange={(e) => setNewUserPassword(e.target.value)}
                      disabled={isAddingUser}
                      className={INPUT_CLASS}
                    />
                  </Field>
                </FieldGrid>
                <SettingsActions>
                  <Button
                    type="submit"
                    isLoading={isAddingUser}
                    leftIcon={<Plus className="h-4 w-4" />}
                  >
                    Add person
                  </Button>
                </SettingsActions>
              </form>
            </SettingsBlock>
            <ChangePasswordForm />
          </>
        )}
      </SettingsPanel>
    </div>
  )
}
