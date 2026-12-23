import { useEffect, useMemo, useState } from 'react';
import { IconArrowsLeftRight, IconBell, IconCalendarEvent, IconChevronLeft, IconChevronRight, IconClock, IconPlus, IconTrash } from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { api, type CalendarEvent } from '@/lib/api';
import holidayData from '@/data/iran-holidays.json';

type Holiday = { date: string; title: string; year: number; source: string };
const holidays = holidayData as Holiday[];
const TEHRAN = 'Asia/Tehran';
const jalaliFormatter = new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', { timeZone: TEHRAN, year: 'numeric', month: 'numeric', day: 'numeric' });
const gregorianFormatter = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', { timeZone: TEHRAN, year: 'numeric', month: '2-digit', day: '2-digit' });
const faNumber = new Intl.NumberFormat('fa-IR');
const faMonth = new Intl.DateTimeFormat('fa-IR-u-ca-persian', { timeZone: TEHRAN, month: 'long', year: 'numeric' });
const faFullDate = new Intl.DateTimeFormat('fa-IR-u-ca-persian', { timeZone: TEHRAN, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const gregorianFullDate = new Intl.DateTimeFormat('en-US-u-ca-gregory', { timeZone: TEHRAN, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const gregorianMonth = new Intl.DateTimeFormat('en-US-u-ca-gregory', { timeZone: TEHRAN, month: 'short', year: 'numeric' });
const faClock = new Intl.DateTimeFormat('fa-IR', { timeZone: TEHRAN, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function parts(formatter: Intl.DateTimeFormat, date: Date) {
  return Object.fromEntries(formatter.formatToParts(date).filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
}
function jalaliKey(date: Date) {
  const p = parts(jalaliFormatter, date);
  return p.year + '-' + String(p.month).padStart(2, '0') + '-' + String(p.day).padStart(2, '0');
}
function normalizeTehranDate(date: Date) {
  const p = parts(gregorianFormatter, date);
  return new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), 12));
}
function addDays(date: Date, amount: number) { return new Date(date.getTime() + amount * 86_400_000); }
function monthStart(anchor: Date) {
  const normalized = normalizeTehranDate(anchor);
  for (let offset = 0; offset < 35; offset += 1) {
    const candidate = addDays(normalized, -offset);
    if (Number(parts(jalaliFormatter, candidate).day) === 1) return candidate;
  }
  return normalized;
}
function gregorianKey(date: Date) {
  const p = parts(gregorianFormatter, date);
  return p.year + '-' + p.month + '-' + p.day;
}
function jalaliToGregorianDate(year: number, month: number, day: number): Date | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day) ||
      year < 1200 || year > 1600 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const daysBeforeMonth = month <= 7 ? (month - 1) * 31 : 6 * 31 + (month - 7) * 30;
  const approximate = new Date(Date.UTC(year + 621, 2, 20 + daysBeforeMonth + day - 1, 12));
  for (let offset = -2; offset <= 2; offset += 1) {
    const candidate = addDays(approximate, offset);
    const p = parts(jalaliFormatter, candidate);
    if (Number(p.year) === year && Number(p.month) === month && Number(p.day) === day) return candidate;
  }
  return null;
}
function latinDigits(value: string) {
  return value.replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));
}
function tehranTimestamp(date: Date, time: string) {
  const [year, month, day] = gregorianKey(date).split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  return new Date(Date.UTC(year, month - 1, day, hour, minute) - 210 * 60_000).toISOString();
}
function eventTime(event: CalendarEvent) { return faClock.format(new Date(event.startsAtUtc)); }
function isAllDay(event: CalendarEvent) { return event.isAllDay === true || event.isAllDay === 1; }

export function CalendarWidget() {
  const [now, setNow] = useState(() => new Date());
  const [visibleMonth, setVisibleMonth] = useState(() => monthStart(new Date()));
  const [selectedDate, setSelectedDate] = useState(() => normalizeTehranDate(new Date()));
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [converterOpen, setConverterOpen] = useState(false);
  const [conversionMode, setConversionMode] = useState<'jalali-to-gregorian' | 'gregorian-to-jalali'>('jalali-to-gregorian');
  const [conversionInput, setConversionInput] = useState('');
  const [conversionResult, setConversionResult] = useState('');
  const [conversionError, setConversionError] = useState('');
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [time, setTime] = useState('');
  const [reminder, setReminder] = useState('0');
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported',
  );

  const loadEvents = async () => {
    try { setEvents(await api.calendar.events()); setError(''); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Calendar events could not be loaded.'); }
    finally { setLoading(false); }
  };

  useEffect(() => {
    const clock = window.setInterval(() => setNow(new Date()), 1000);
    void loadEvents();
    const refresh = window.setInterval(() => void loadEvents(), 30_000);
    return () => { window.clearInterval(clock); window.clearInterval(refresh); };
  }, []);

  const todayKey = jalaliKey(now);
  const selectedKey = jalaliKey(selectedDate);
  const currentParts = parts(jalaliFormatter, visibleMonth);
  const monthTitle = faMonth.format(visibleMonth);
  const cells = useMemo(() => {
    const firstDayOffset = (monthStart(visibleMonth).getUTCDay() + 1) % 7;
    const firstCell = addDays(monthStart(visibleMonth), -firstDayOffset);
    return Array.from({ length: 42 }, (_, index) => addDays(firstCell, index));
  }, [visibleMonth]);
  const activeMonthCells = cells.filter((date) => {
    const p = parts(jalaliFormatter, date);
    return Number(p.year) === Number(currentParts.year) && Number(p.month) === Number(currentParts.month);
  });
  const firstGregorianMonth = activeMonthCells[0] ? gregorianMonth.format(activeMonthCells[0]) : '';
  const lastGregorianMonth = activeMonthCells.length ? gregorianMonth.format(activeMonthCells[activeMonthCells.length - 1]) : '';
  const gregorianMonthTitle = firstGregorianMonth === lastGregorianMonth
    ? firstGregorianMonth
    : firstGregorianMonth + ' – ' + lastGregorianMonth;

  const eventsByDate = useMemo(() => {
    const grouped = new Map<string, CalendarEvent[]>();
    for (const event of events) grouped.set(event.jalaliDate, [...(grouped.get(event.jalaliDate) ?? []), event]);
    return grouped;
  }, [events]);
  const holidayByDate = useMemo(() => {
    const grouped = new Map<string, string[]>();
    for (const holiday of holidays) grouped.set(holiday.date, [...(grouped.get(holiday.date) ?? []), holiday.title]);
    return grouped;
  }, []);
  const selectedEvents = eventsByDate.get(selectedKey) ?? [];
  const selectedHolidays = holidayByDate.get(selectedKey) ?? [];

  const moveMonth = (direction: -1 | 1) => {
    const next = monthStart(addDays(visibleMonth, direction === 1 ? 40 : -1));
    setVisibleMonth(next);
    setSelectedDate(next);
  };
  const openNewEvent = () => {
    setTitle(''); setDescription(''); setTime(''); setReminder('0'); setDialogOpen(true);
  };
  const enableNotifications = async () => {
    if (!('Notification' in window)) { setPermission('unsupported'); return; }
    setPermission(await Notification.requestPermission());
  };
  const saveEvent = async () => {
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      const allDay = !time;
      const saved = await api.calendar.createEvent({
        title: title.trim(), description: description.trim(), jalaliDate: selectedKey,
        startsAtUtc: tehranTimestamp(selectedDate, time || '09:00'),
        isAllDay: allDay, reminderMinutes: Number(reminder),
      });
      setEvents((current) => [...current, saved].sort((a, b) => a.startsAtUtc.localeCompare(b.startsAtUtc)));
      setDialogOpen(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The event could not be saved.'); }
    finally { setSaving(false); }
  };
  const deleteEvent = async (id: string) => {
    try { await api.calendar.deleteEvent(id); setEvents((current) => current.filter((event) => event.id !== id)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'The event could not be deleted.'); }
  };
  const convertDate = () => {
    setConversionError('');
    setConversionResult('');
    const raw = latinDigits(conversionInput.trim());
    if (conversionMode === 'jalali-to-gregorian') {
      const match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(raw);
      if (!match) { setConversionError('Enter a Jalali date in YYYY/MM/DD format.'); return; }
      const converted = jalaliToGregorianDate(Number(match[1]), Number(match[2]), Number(match[3]));
      if (!converted) { setConversionError('The Jalali date is not valid.'); return; }
      setConversionResult('Gregorian: ' + gregorianFullDate.format(converted) + ' · ' + gregorianKey(converted));
      return;
    }
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (!match) { setConversionError('Choose a valid Gregorian date.'); return; }
    const converted = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12));
    const actual = parts(gregorianFormatter, converted);
    if (Number(actual.year) !== Number(match[1]) || Number(actual.month) !== Number(match[2]) || Number(actual.day) !== Number(match[3])) {
      setConversionError('The Gregorian date is not valid.'); return;
    }
    const jalali = parts(jalaliFormatter, converted);
    setConversionResult('Jalali: ' + faFullDate.format(converted) + ' · ' +
      [jalali.year, String(jalali.month).padStart(2, '0'), String(jalali.day).padStart(2, '0')].join('/'));
  };

  return (
    <>
      <Card className="dashboard-panel dashboard-calendar-card">
        <CardHeader className="dashboard-panel-header">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-1.5"><IconCalendarEvent className="size-4 text-primary" /> Persian calendar</CardTitle>
            <CardDescription>Persian and Gregorian dates, official holidays and your events</CardDescription>
          </div>
          <div className="flex items-center gap-1.5">
            {permission === 'default' && (
              <Button variant="outline" size="xs" onClick={() => void enableNotifications()} title="Enable browser notifications"><IconBell className="size-3.5" /> Enable alerts</Button>
            )}
            <Button size="xs" variant="outline" onClick={() => { setConversionInput(''); setConversionResult(''); setConversionError(''); setConverterOpen(true); }}>
              <IconArrowsLeftRight className="size-3.5" /> Convert date
            </Button>
            <Button size="xs" onClick={openNewEvent}><IconPlus className="size-3.5" /> Add event</Button>
          </div>
        </CardHeader>
        <CardContent className="dashboard-calendar-content grid gap-3 pt-2 lg:grid-cols-[minmax(0,1.25fr)_minmax(220px,0.75fr)]">
          <div className="min-w-0">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div>
                <p className="text-sm font-semibold" lang="fa" dir="rtl">{monthTitle}</p>
                <p className="text-[10px] text-muted-foreground">Gregorian · {gregorianMonthTitle}</p>
                <p className="text-[9px] text-muted-foreground">Timezone: Asia/Tehran</p>
              </div>
              <div className="flex items-center gap-1">
                <Button size="icon" variant="outline" onClick={() => { setVisibleMonth(monthStart(new Date())); setSelectedDate(normalizeTehranDate(new Date())); }} title="Today"><IconClock className="size-4" /></Button>
                <Button size="icon" variant="outline" onClick={() => moveMonth(-1)} aria-label="Previous month"><IconChevronLeft className="size-4" /></Button>
                <Button size="icon" variant="outline" onClick={() => moveMonth(1)} aria-label="Next month"><IconChevronRight className="size-4" /></Button>
              </div>
            </div>
            <div className="grid grid-cols-7 gap-1 text-center">
              {['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'].map((day, index) => <div key={day} lang="fa" dir="rtl" className={'py-1 text-[10px] font-semibold ' + (index === 6 ? 'text-destructive' : 'text-muted-foreground')}>{day}</div>)}
              {cells.map((date) => {
                const key = jalaliKey(date);
                const p = parts(jalaliFormatter, date);
                const inMonth = Number(p.year) === Number(currentParts.year) && Number(p.month) === Number(currentParts.month);
                const isToday = key === todayKey;
                const isSelected = key === selectedKey;
                const names = holidayByDate.get(key) ?? [];
                const isFriday = date.getUTCDay() === 5;
                const hasEvents = (eventsByDate.get(key)?.length ?? 0) > 0;
                const classes = [
                  'dashboard-calendar-day relative flex min-h-[32px] flex-col items-center justify-center rounded-md border text-xs transition-colors',
                  !inMonth ? 'border-transparent text-muted-foreground/35' : 'border-border/50',
                  isFriday || names.length ? 'text-destructive' : '',
                  isSelected ? 'border-primary bg-primary/10 font-bold ring-1 ring-primary/40' : 'hover:border-primary/40 hover:bg-accent',
                  isToday && !isSelected ? 'bg-primary/5 font-bold' : '',
                ].join(' ');
                return (
                  <button key={key} type="button" onClick={() => setSelectedDate(date)}
                    title={[...names, ...(hasEvents ? ['Has events'] : [])].join(' · ')}
                    aria-label={key + (names.length ? ', ' + names.join(', ') : '')} className={classes}>
                    <span lang="fa" className="leading-none">{faNumber.format(Number(p.day))}</span>
                    <span className="mt-0.5 text-[8px] leading-none text-muted-foreground/75">{Number(parts(gregorianFormatter, date).day)}</span>
                    <span className="mt-0.5 flex h-1.5 items-center gap-0.5">
                      {(names.length > 0 || isFriday) && <span className="size-1 rounded-full bg-destructive" />}
                      {hasEvents && <span className="size-1 rounded-full bg-primary" />}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3 text-[10px] text-muted-foreground">
              <span className="flex items-center gap-1"><i className="size-1.5 rounded-full bg-destructive" /> Holiday / Friday</span>
              <span className="flex items-center gap-1"><i className="size-1.5 rounded-full bg-primary" /> Event</span>
              <span className="flex items-center gap-1"><i className="size-2 rounded-sm border border-primary" /> Today / selected</span>
            </div>
            <p className="mt-2 text-[9px] text-muted-foreground">Holiday data: 1405 University of Tehran calendar dataset; 1406 community dataset. Confirm annual updates before relying on religious holiday dates.</p>
          </div>
          <div className="flex min-w-0 flex-col rounded-lg border border-border/70 bg-secondary/20 p-3">
            <div className="mb-3">
              <p className="text-xs font-semibold" lang="fa" dir="rtl">{faFullDate.format(selectedDate)}</p>
              <p className="mt-0.5 text-[10px] text-muted-foreground">{gregorianFullDate.format(selectedDate)}</p>
              <div className="mt-1 flex flex-wrap gap-1">
                {selectedKey === todayKey && <Badge variant="success">Today</Badge>}
                {selectedHolidays.map((holiday) => <Badge key={holiday} variant="warning"><span lang="fa" dir="rtl">{holiday}</span></Badge>)}
              </div>
            </div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Events</span>
              <Button variant="ghost" size="xs" onClick={openNewEvent}><IconPlus className="size-3.5" /> Add</Button>
            </div>
            <div className="dashboard-calendar-events min-h-[100px] flex-1 space-y-2">
              {loading ? <p className="text-xs text-muted-foreground">Loading events…</p>
                : selectedEvents.length ? selectedEvents.map((event) => (
                  <div key={event.id} className="group flex items-start gap-2 rounded-md border border-border/70 bg-card p-2">
                    <span className="mt-0.5 size-1.5 shrink-0 rounded-full bg-primary" />
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-xs font-semibold" dir="auto">{event.title}</p>
                      <p className="mt-0.5 text-[10px] text-muted-foreground">{isAllDay(event) ? 'All day' : eventTime(event)} · reminder {event.reminderMinutes ? String(event.reminderMinutes) + ' min before' : 'at event time'}</p>
                      {event.description && <p className="mt-1 whitespace-pre-wrap text-[10px] text-muted-foreground" dir="auto">{event.description}</p>}
                    </div>
                    <button type="button" onClick={() => void deleteEvent(event.id)} className="rounded p-1 text-muted-foreground opacity-70 hover:bg-destructive/10 hover:text-destructive" aria-label={'Delete ' + event.title}><IconTrash className="size-3.5" /></button>
                  </div>
                )) : <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">No events for this day.</p>}
            </div>
            {error && <p className="mt-2 text-[10px] text-destructive" role="alert">{error}</p>}
            <p className="mt-3 text-[9px] text-muted-foreground">{permission === 'granted' ? 'Browser notifications are enabled.' : permission === 'denied' ? 'Browser notifications are blocked in browser settings; in-app reminders remain available.' : permission === 'unsupported' ? 'This browser does not support notifications.' : 'Enable browser notifications to receive desktop alerts while this app is open.'}</p>
          </div>
        </CardContent>
      </Card>
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add calendar event</DialogTitle><DialogDescription>{faFullDate.format(selectedDate)} · {gregorianFullDate.format(selectedDate)} · Asia/Tehran</DialogDescription></DialogHeader>
          <div className="space-y-3">
            <label className="block space-y-1 text-xs font-medium">Title
              <Input value={title} onChange={(event) => setTitle(event.target.value)} dir="auto" maxLength={160} placeholder="e.g. Branch maintenance" autoFocus />
            </label>
            <label className="block space-y-1 text-xs font-medium">Description
              <textarea value={description} onChange={(event) => setDescription(event.target.value)} dir="auto" rows={3} maxLength={2000} placeholder="Optional details" className="w-full rounded-md border border-border bg-input px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 outline-none focus:border-primary/60 focus:ring-[3px] focus:ring-ring" />
            </label>
            <label className="block space-y-1 text-xs font-medium">Time (leave empty for all-day event)
              <Input type="time" value={time} onChange={(event) => setTime(event.target.value)} />
            </label>
            <label className="block space-y-1 text-xs font-medium">Reminder
              <select value={reminder} onChange={(event) => setReminder(event.target.value)} className="h-9 w-full rounded-md border border-border bg-input px-3 text-sm text-foreground">
                <option value="0">At event time</option><option value="5">5 minutes before</option><option value="10">10 minutes before</option><option value="15">15 minutes before</option><option value="30">30 minutes before</option><option value="60">1 hour before</option>
              </select>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
              <Button onClick={() => void saveEvent()} disabled={!title.trim() || saving}>{saving ? 'Saving…' : 'Save event'}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={converterOpen} onOpenChange={setConverterOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Gregorian and Jalali date converter</DialogTitle>
            <DialogDescription>Convert a date in either direction. Dates are interpreted in the Asia/Tehran timezone.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block space-y-1 text-xs font-medium">
              Conversion direction
              <select
                value={conversionMode}
                onChange={(event) => {
                  setConversionMode(event.target.value as 'jalali-to-gregorian' | 'gregorian-to-jalali');
                  setConversionInput('');
                  setConversionResult('');
                  setConversionError('');
                }}
                className="h-10 w-full rounded-md border border-border bg-input px-3 text-sm"
              >
                <option value="jalali-to-gregorian">Jalali → Gregorian</option>
                <option value="gregorian-to-jalali">Gregorian → Jalali</option>
              </select>
            </label>
            <label className="block space-y-1 text-xs font-medium">
              {conversionMode === 'jalali-to-gregorian' ? 'Jalali date (YYYY/MM/DD)' : 'Gregorian date'}
              <Input
                type={conversionMode === 'gregorian-to-jalali' ? 'date' : 'text'}
                value={conversionInput}
                onChange={(event) => { setConversionInput(event.target.value); setConversionResult(''); setConversionError(''); }}
                placeholder="1405/01/01"
                dir="ltr"
              />
            </label>
            <Button className="w-full" onClick={convertDate} disabled={!conversionInput.trim()}>
              <IconArrowsLeftRight className="size-4" /> Convert date
            </Button>
            {conversionResult && <div className="rounded-lg border border-success/30 bg-success/10 px-3 py-3 text-sm font-semibold text-foreground" role="status">{conversionResult}</div>}
            {conversionError && <p className="text-xs text-error" role="alert">{conversionError}</p>}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
