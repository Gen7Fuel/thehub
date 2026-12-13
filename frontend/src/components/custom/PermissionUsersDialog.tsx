import { useEffect, useState } from "react";
import { usersApi } from "@/api/users/users.service";
import type { PermissionUser } from "@/api/users/users.api";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";

export function PermissionUsersDialog({
  permId,
  permissionName,
  open,
  onOpenChange,
}: {
  permId: number | null;
  permissionName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [users, setUsers] = useState<PermissionUser[]>([]);
  const [search, setSearch] = useState("");
  // current checked state, keyed by user _id
  const [checked, setChecked] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!open || permId == null) return;

    let cancelled = false;
    setSearch("");
    setLoading(true);

    usersApi
      .listByPermission(permId, permissionName)
      .then((fetched) => {
        if (cancelled) return;
        setUsers(fetched || []);
        setChecked(
          Object.fromEntries(fetched.map((u) => [u._id, u.value]))
        );
      })
      .catch((error) => {
        console.error("Error fetching users for permission:", error);
        if (!cancelled) alert("Failed to load users for this permission.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, permId]);

  const query = search.trim().toLowerCase();
  const visibleUsers = query
    ? users.filter((user) =>
        [`${user.firstName} ${user.lastName}`, user.email, user.roleName]
          .some((value) => value?.toLowerCase().includes(query))
      )
    : users;

  const handleDeselectAll = () => {
    setChecked((prev) =>
      Object.fromEntries(Object.keys(prev).map((id) => [id, false]))
    );
  };

  const handleSave = async () => {
    if (permId == null) return;

    const changes = users
      .filter((u) => checked[u._id] !== u.value)
      .map((u) => ({ userId: u._id, value: checked[u._id] }));

    if (changes.length === 0) {
      onOpenChange(false);
      return;
    }

    setSaving(true);
    try {
      await usersApi.updateByPermission(permId, permissionName, changes);
      alert("Users updated successfully!");
      onOpenChange(false);
    } catch (error) {
      console.error("Error saving users for permission:", error);
      alert("Failed to update users for this permission.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Users with "{permissionName}"</DialogTitle>
        </DialogHeader>

        <Input
          type="search"
          aria-label="Search permission users"
          placeholder="Search by name, email, or role"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />

        <div className="flex items-center justify-between">
          <span className="text-sm text-gray-500">
            {loading ? "Loading users..." : query ? `${visibleUsers.length} of ${users.length} users` : `${users.length} user(s)`}
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={handleDeselectAll}
            disabled={loading || users.length === 0}
          >
            {query ? "Deselect All Users" : "Deselect All"}
          </Button>
        </div>

        <ScrollArea className="h-72 rounded-md border p-2">
          {!loading && visibleUsers.length === 0 && (
            <p className="text-sm text-gray-500 p-2">{query ? "No users match your search." : "No users found."}</p>
          )}
          <ul className="space-y-1">
            {visibleUsers.map((user) => (
              <li
                key={user._id}
                className="flex items-center space-x-2 p-2 rounded hover:bg-gray-50"
              >
                <Checkbox
                  checked={!!checked[user._id]}
                  onCheckedChange={(value) =>
                    setChecked((prev) => ({ ...prev, [user._id]: !!value }))
                  }
                />
                <div className="flex flex-col">
                  <span className="text-sm">
                    {user.firstName} {user.lastName}
                  </span>
                  <span className="text-xs text-gray-500">
                    {user.email}
                    {user.roleName ? ` • ${user.roleName}` : ""}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </ScrollArea>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={loading || saving}>
            {saving ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
