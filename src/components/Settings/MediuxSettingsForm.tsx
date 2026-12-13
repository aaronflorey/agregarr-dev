import Button from '@app/components/Common/Button';
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDownOnSquareIcon } from '@heroicons/react/24/outline';
import { Bars3Icon, PlusIcon, TrashIcon } from '@heroicons/react/24/solid';
import { toMediuxUserKey } from '@server/constants/mediux';
import type { MediuxPinnedSet, MediuxSettings } from '@server/lib/settings';
import axios from 'axios';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { useToasts } from 'react-toast-notifications';
import useSWR from 'swr';

const messages = defineMessages({
  mediuxSettings: 'MediUX Settings',
  mediuxSettingsDescription:
    'Choose which MediUX posters are used when MediUX is the overlay poster source or a franchise collection uses MediUX posters. Pinned sets come first, then preferred creators in order, then the most downloaded set from any other creator.',
  pinnedSets: 'Pinned Sets and Boxsets',
  pinnedSetsTip:
    'Paste a mediux.io/sets/… or mediux.io/boxsets/… link, or choose the type and enter its ID. Pinned sets are used even if their creator is excluded. Drag to set priority.',
  pinnedSetPlaceholder: 'Link or ID',
  set: 'Set',
  boxset: 'Boxset',
  preferredUsers: 'Preferred Creators',
  preferredUsersTip:
    'MediUX usernames or mediux.io/users/… links. When several preferred creators have a poster, the highest in this list wins, using their most downloaded set. Drag to set priority.',
  excludedUsers: 'Excluded Creators',
  excludedUsersTip:
    'Posters from these creators are never picked unless one of their sets is pinned.',
  usernamePlaceholder: 'Username or profile link',
  add: 'Add',
  remove: 'Remove',
  dragToReorder: 'Drag to reorder',
  invalidUsername: 'Enter a MediUX username or a mediux.io/users/… link',
  invalidSet:
    'Enter a mediux.io/sets/… or mediux.io/boxsets/… link, or a numeric ID',
  save: 'Save Changes',
  saving: 'Saving…',
  toastSuccess: 'MediUX settings saved successfully!',
  toastFailure: 'Something went wrong while saving MediUX settings.',
});

const toPinnedSet = (
  input: string,
  fallbackType: MediuxPinnedSet['type']
): MediuxPinnedSet | undefined => {
  const trimmed = input.trim();
  const link = trimmed.match(/mediux\.io\/(sets|boxsets)\/(\d+)/i);
  if (link) {
    return {
      type: link[1].toLowerCase() === 'boxsets' ? 'boxset' : 'set',
      id: Number(link[2]),
    };
  }
  return /^\d+$/.test(trimmed) && Number(trimmed) > 0
    ? { type: fallbackType, id: Number(trimmed) }
    : undefined;
};

const pinnedKey = (pinned: MediuxPinnedSet) => `${pinned.type}-${pinned.id}`;

const SortableRow = ({
  id,
  dragLabel,
  removeLabel,
  onRemove,
  children,
}: {
  id: string;
  dragLabel: string;
  removeLabel: string;
  onRemove: () => void;
  children: ReactNode;
}) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });

  return (
    <li
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition: isDragging ? 'none' : transition,
      }}
      className={`flex items-center gap-2 rounded-lg bg-stone-800 p-2 shadow ring-1 ring-stone-500 ${
        isDragging ? 'z-50 opacity-50' : ''
      }`}
    >
      <div
        {...attributes}
        {...listeners}
        className="cursor-grab p-1 text-gray-400 transition-colors hover:text-white active:cursor-grabbing"
        aria-label={dragLabel}
        title={dragLabel}
      >
        <Bars3Icon className="h-4 w-4" />
      </div>
      <div className="min-w-0 flex-1 truncate text-sm text-gray-200">
        {children}
      </div>
      <button
        type="button"
        onClick={onRemove}
        aria-label={removeLabel}
        title={removeLabel}
        className="p-1 text-gray-400 transition-colors hover:text-white"
      >
        <TrashIcon className="h-4 w-4" />
      </button>
    </li>
  );
};

const MediuxSettingsForm = () => {
  const intl = useIntl();
  const { addToast } = useToasts();
  const { data, mutate } = useSWR<MediuxSettings>('/api/v1/settings/mediux');
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const [preferredUsers, setPreferredUsers] = useState<string[]>([]);
  const [excludedUsers, setExcludedUsers] = useState<string[]>([]);
  const [pinnedSets, setPinnedSets] = useState<MediuxPinnedSet[]>([]);
  const [preferredInput, setPreferredInput] = useState('');
  const [excludedInput, setExcludedInput] = useState('');
  const [pinnedInput, setPinnedInput] = useState('');
  const [pinnedType, setPinnedType] = useState<MediuxPinnedSet['type']>('set');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!data) return;
    setPreferredUsers(data.preferredUsers ?? []);
    setExcludedUsers(data.excludedUsers ?? []);
    setPinnedSets(data.pinnedSets ?? []);
  }, [data]);

  const addUser = (
    input: string,
    list: string[],
    setList: (next: string[]) => void,
    clearInput: () => void,
    field: string
  ) => {
    const key = toMediuxUserKey(input);
    if (!key) {
      setErrors((e) => ({
        ...e,
        [field]: intl.formatMessage(messages.invalidUsername),
      }));
      return;
    }
    setErrors((e) => ({ ...e, [field]: '' }));
    if (!list.includes(key)) setList([...list, key]);
    clearInput();
  };

  const addPinned = () => {
    const pinned = toPinnedSet(pinnedInput, pinnedType);
    if (!pinned) {
      setErrors((e) => ({
        ...e,
        pinned: intl.formatMessage(messages.invalidSet),
      }));
      return;
    }
    setErrors((e) => ({ ...e, pinned: '' }));
    if (!pinnedSets.some((p) => pinnedKey(p) === pinnedKey(pinned))) {
      setPinnedSets([...pinnedSets, pinned]);
    }
    setPinnedInput('');
  };

  const reorder =
    <T,>(list: T[], keyOf: (item: T) => string, setList: (next: T[]) => void) =>
    ({ active, over }: DragEndEvent) => {
      if (!over || active.id === over.id) return;
      const from = list.findIndex((item) => keyOf(item) === active.id);
      const to = list.findIndex((item) => keyOf(item) === over.id);
      if (from === -1 || to === -1) return;
      setList(arrayMove(list, from, to));
    };

  const save = async () => {
    setIsSaving(true);
    try {
      await axios.post('/api/v1/settings/mediux', {
        preferredUsers,
        excludedUsers,
        pinnedSets,
      });
      addToast(intl.formatMessage(messages.toastSuccess), {
        appearance: 'success',
        autoDismiss: true,
      });
    } catch (e) {
      addToast(
        e.response?.data?.message || intl.formatMessage(messages.toastFailure),
        { appearance: 'error', autoDismiss: true }
      );
    } finally {
      setIsSaving(false);
      mutate();
    }
  };

  const addRow = (
    value: string,
    onChange: (value: string) => void,
    onAdd: () => void,
    placeholder: string,
    id: string,
    prefix?: ReactNode
  ) => (
    <div className="mt-2 flex gap-2">
      {prefix}
      <input
        id={id}
        type="text"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onAdd();
          }
        }}
      />
      <Button
        buttonType="default"
        type="button"
        onClick={onAdd}
        disabled={!value.trim()}
      >
        <PlusIcon />
        <span>{intl.formatMessage(messages.add)}</span>
      </Button>
    </div>
  );

  const dragLabel = intl.formatMessage(messages.dragToReorder);
  const removeLabel = intl.formatMessage(messages.remove);

  return (
    <>
      <div className="section">
        <div className="mb-6 mt-10">
          <h3 className="heading">
            {intl.formatMessage(messages.mediuxSettings)}
          </h3>
          <p className="description">
            {intl.formatMessage(messages.mediuxSettingsDescription)}
          </p>
        </div>
      </div>
      <form
        className="section"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="form-row">
          <label htmlFor="mediuxPinnedSet" className="text-label">
            {intl.formatMessage(messages.pinnedSets)}
            <span className="label-tip">
              {intl.formatMessage(messages.pinnedSetsTip)}
            </span>
          </label>
          <div className="form-input-area">
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={reorder(pinnedSets, pinnedKey, setPinnedSets)}
            >
              <SortableContext
                items={pinnedSets.map(pinnedKey)}
                strategy={verticalListSortingStrategy}
              >
                <ul className="space-y-2">
                  {pinnedSets.map((pinned) => (
                    <SortableRow
                      key={pinnedKey(pinned)}
                      id={pinnedKey(pinned)}
                      dragLabel={dragLabel}
                      removeLabel={removeLabel}
                      onRemove={() =>
                        setPinnedSets(
                          pinnedSets.filter(
                            (p) => pinnedKey(p) !== pinnedKey(pinned)
                          )
                        )
                      }
                    >
                      <a
                        href={`https://mediux.io/${
                          pinned.type === 'boxset' ? 'boxsets' : 'sets'
                        }/${pinned.id}`}
                        target="_blank"
                        rel="noreferrer"
                        className="hover:underline"
                      >
                        {intl.formatMessage(
                          pinned.type === 'boxset'
                            ? messages.boxset
                            : messages.set
                        )}{' '}
                        {pinned.id}
                      </a>
                    </SortableRow>
                  ))}
                </ul>
              </SortableContext>
            </DndContext>
            {addRow(
              pinnedInput,
              setPinnedInput,
              addPinned,
              intl.formatMessage(messages.pinnedSetPlaceholder),
              'mediuxPinnedSet',
              <select
                aria-label={intl.formatMessage(messages.pinnedSets)}
                value={pinnedType}
                onChange={(e) =>
                  setPinnedType(e.target.value as MediuxPinnedSet['type'])
                }
                className="!w-32 !flex-none"
              >
                <option value="set">{intl.formatMessage(messages.set)}</option>
                <option value="boxset">
                  {intl.formatMessage(messages.boxset)}
                </option>
              </select>
            )}
            {errors.pinned && <div className="error">{errors.pinned}</div>}
          </div>
        </div>

        <div className="form-row">
          <label htmlFor="mediuxPreferredUser" className="text-label">
            {intl.formatMessage(messages.preferredUsers)}
            <span className="label-tip">
              {intl.formatMessage(messages.preferredUsersTip)}
            </span>
          </label>
          <div className="form-input-area">
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={reorder(
                preferredUsers,
                (user) => user,
                setPreferredUsers
              )}
            >
              <SortableContext
                items={preferredUsers}
                strategy={verticalListSortingStrategy}
              >
                <ul className="space-y-2">
                  {preferredUsers.map((user) => (
                    <SortableRow
                      key={user}
                      id={user}
                      dragLabel={dragLabel}
                      removeLabel={removeLabel}
                      onRemove={() =>
                        setPreferredUsers(
                          preferredUsers.filter((u) => u !== user)
                        )
                      }
                    >
                      <a
                        href={`https://mediux.io/users/${user}`}
                        target="_blank"
                        rel="noreferrer"
                        className="hover:underline"
                      >
                        {user}
                      </a>
                    </SortableRow>
                  ))}
                </ul>
              </SortableContext>
            </DndContext>
            {addRow(
              preferredInput,
              setPreferredInput,
              () =>
                addUser(
                  preferredInput,
                  preferredUsers,
                  setPreferredUsers,
                  () => setPreferredInput(''),
                  'preferred'
                ),
              intl.formatMessage(messages.usernamePlaceholder),
              'mediuxPreferredUser'
            )}
            {errors.preferred && (
              <div className="error">{errors.preferred}</div>
            )}
          </div>
        </div>

        <div className="form-row">
          <label htmlFor="mediuxExcludedUser" className="text-label">
            {intl.formatMessage(messages.excludedUsers)}
            <span className="label-tip">
              {intl.formatMessage(messages.excludedUsersTip)}
            </span>
          </label>
          <div className="form-input-area">
            <ul className="space-y-2">
              {excludedUsers.map((user) => (
                <li
                  key={user}
                  className="flex items-center gap-2 rounded-lg bg-stone-800 p-2 shadow ring-1 ring-stone-500"
                >
                  <a
                    href={`https://mediux.io/users/${user}`}
                    target="_blank"
                    rel="noreferrer"
                    className="min-w-0 flex-1 truncate text-sm text-gray-200 hover:underline"
                  >
                    {user}
                  </a>
                  <button
                    type="button"
                    onClick={() =>
                      setExcludedUsers(excludedUsers.filter((u) => u !== user))
                    }
                    aria-label={removeLabel}
                    title={removeLabel}
                    className="p-1 text-gray-400 transition-colors hover:text-white"
                  >
                    <TrashIcon className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
            {addRow(
              excludedInput,
              setExcludedInput,
              () =>
                addUser(
                  excludedInput,
                  excludedUsers,
                  setExcludedUsers,
                  () => setExcludedInput(''),
                  'excluded'
                ),
              intl.formatMessage(messages.usernamePlaceholder),
              'mediuxExcludedUser'
            )}
            {errors.excluded && <div className="error">{errors.excluded}</div>}
          </div>
        </div>

        <div className="actions">
          <div className="flex justify-end">
            <span className="ml-3 inline-flex rounded-md shadow-sm">
              <Button buttonType="primary" type="submit" disabled={isSaving}>
                <ArrowDownOnSquareIcon />
                <span>
                  {isSaving
                    ? intl.formatMessage(messages.saving)
                    : intl.formatMessage(messages.save)}
                </span>
              </Button>
            </span>
          </div>
        </div>
      </form>
    </>
  );
};

export default MediuxSettingsForm;
