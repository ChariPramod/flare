'use client';
import { useQueryClient } from '@tanstack/react-query';
import { Ellipsis, FlaskConical, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { recipientText, targetText, type ReceivingRule } from '../lib/receiving';
import { Button, IconButton } from './ds/button';
import { TableTitle } from './ds/data-table';
import { ConfirmDialog, Dialog, DialogContent } from './ds/dialog';
import { Drawer, DrawerContent } from './ds/drawer';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { Menu, MenuContent, MenuItem, MenuTrigger } from './ds/menu';
import { Switch } from './ds/switch';
import { toast } from './ds/toast';
import { useAddressItem } from './operations/address';
import { rulesPath, useRules, useWebhooks } from './receiving-rule-data';
import { RuleFace } from './receiving-rule-face';
import { TestRule } from './receiving-rule-test';
import { ListTable, type ListColumn } from './sending-list';
import { ProblemBanner } from './sending-parts';
import styles from './sending.module.css';

const ruleId = ({ id }: ReceivingRule) => id;

export function ReceivingRules({ writable, onAdd }: { writable: boolean; onAdd: () => void }) {
  const client = useQueryClient();
  const query = useRules();
  const item = useAddressItem('rule');
  const webhooks = useWebhooks().data?.data;
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<unknown>();
  const [testing, setTesting] = useState<ReceivingRule>();
  const [testOpen, setTestOpen] = useState(false);
  const [removing, setRemoving] = useState<ReceivingRule>();
  const [removeOpen, setRemoveOpen] = useState(false);
  const change = async (rule: ReceivingRule) => {
    setBusy(rule.id);
    setError(undefined);
    try {
      await api(`${rulesPath}/${rule.id}`, 'PATCH', { enabled: !rule.enabled });
      await query.refetch();
    } catch (problem) {
      setError(problem);
    } finally {
      setBusy('');
    }
  };
  const test = (rule: ReceivingRule) => {
    setTesting(rule);
    setTestOpen(true);
  };
  const remove = (rule: ReceivingRule) => {
    setRemoving(rule);
    setRemoveOpen(true);
  };
  const target = (rule: ReceivingRule) => targetText(rule, webhooks);
  const columns: ListColumn<ReceivingRule>[] = [
    {
      id: 'recipient',
      header: 'Sent to',
      sortable: true,
      read: recipientText,
      cell: (rule) => <TableTitle title={recipientText(rule)} />,
    },
    {
      id: 'target',
      header: 'Goes to',
      width: 300,
      sortable: true,
      read: target,
      cell: (rule) => (
        <TableTitle
          title={target(rule)}
          detail={rule.forward ? `From ${rule.forward.from}` : undefined}
        />
      ),
    },
    {
      id: 'enabled',
      header: 'State',
      width: 130,
      sortable: true,
      read: (rule) => (rule.enabled ? 'Enabled' : 'Disabled'),
      cell: (rule) => (
        <span className={styles.state}>
          {writable && (
            <Switch
              size="sm"
              aria-label={`Forward ${recipientText(rule)}`}
              checked={rule.enabled}
              disabled={busy === rule.id}
              onCheckedChange={() => void change(rule)}
            />
          )}
          {rule.enabled ? 'Enabled' : 'Disabled'}
        </span>
      ),
    },
    ...(writable
      ? [
          {
            id: 'actions',
            header: 'Actions',
            kind: 'actions' as const,
            width: 64,
            cell: (rule: ReceivingRule) => (
              <Menu>
                <MenuTrigger asChild>
                  <IconButton label={`Actions for ${recipientText(rule)}`} size="sm">
                    <Ellipsis aria-hidden="true" />
                  </IconButton>
                </MenuTrigger>
                <MenuContent align="end">
                  <MenuItem icon={<FlaskConical size={16} />} onSelect={() => test(rule)}>
                    Test rule
                  </MenuItem>
                  <MenuItem icon={<Trash2 size={16} />} tone="danger" onSelect={() => remove(rule)}>
                    Delete
                  </MenuItem>
                </MenuContent>
              </Menu>
            ),
          },
        ]
      : []),
  ];
  return (
    <>
      <ProblemBanner title="The rule was not changed" error={error} />
      <ListTable
        label="Forwarding rules"
        noun="rules"
        query={query}
        rows={query.data?.data}
        columns={columns}
        rowId={ruleId}
        rowName={recipientText}
        onRowOpen={(rule) => item.show(rule.id)}
        lines={2}
        prefix="forwarding"
        shortcut={null}
        searchLabel="Search forwarding rules…"
        searchText={(rule) => `${rule.recipient} ${target(rule)} ${rule.forward?.from ?? ''}`}
        empty={
          <EmptyState
            picture={<EmptyPicture name="domains" />}
            title="No forwarding rule yet"
            action={
              writable && (
                <Button size="sm" variant="outline" onClick={onAdd}>
                  Add your first rule
                </Button>
              )
            }
          >
            A rule sends received mail on to the addresses or the webhook you choose.
          </EmptyState>
        }
      />
      <Drawer open={item.open} onOpenChange={(open) => !open && item.close()}>
        <DrawerContent>
          {item.id && <RuleFace id={item.id} writable={writable} onTest={test} onDelete={remove} />}
        </DrawerContent>
      </Drawer>
      <Dialog open={testOpen} onOpenChange={setTestOpen}>
        <DialogContent>{testing && <TestRule rule={testing} />}</DialogContent>
      </Dialog>
      <ConfirmDialog
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        title="Delete this rule?"
        description={
          removing &&
          `Mail for ${recipientText(removing)} is no longer sent on to ${target(removing)}. It still arrives here.`
        }
        confirmLabel="Delete rule"
        onConfirm={async () => {
          await api(`${rulesPath}/${removing!.id}`, 'DELETE');
          toast.success('Rule deleted');
          item.close();
          await client.invalidateQueries({ queryKey: ['api', rulesPath] });
        }}
      />
    </>
  );
}
