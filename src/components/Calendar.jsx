/**
 * Calendar.jsx — FullCalendar + EventModal + MonthYearPicker + MiniCalendar.
 * Extracted from LibraryView.jsx. Used by CalendarView (full page) and
 * LibraryView's planner tab (embedded).
 */
import { useState, useRef, useEffect, useLayoutEffect } from 'react'
import useAppStore from '@/store/useAppStore'
import { saveCalendarEvents } from '@/lib/storage'
import SegmentedControl from '@/components/SegmentedControl'
import Toast from '@/components/ui/Toast'
import { createPortal } from 'react-dom'
import { AlertTriangle, AlignLeft, Bell, Calendar, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Globe, Layers, MapPin, MoveRight, Navigation, Palette, Pencil, Plus, RefreshCw, Search, Trash2, Users, Video, X } from 'lucide-react'
import { hexLuminance } from '@/lib/canvasSurface'
import { COMMON_TIMEZONES, getHomeTimezone, tzShortLabel, tzOffsetLabel, convertWallTime } from '@/lib/timezone'

// Contrast-aware text color for a solid-fill chip/block of color `c`.
const getContrastText = (c) => hexLuminance(c) <= 128 ? '#fff' : '#1a1a1a'

// Event chip — solid fill of the event's own color, text color derived
// for contrast against it rather than a separate border-bar tell.
const eventChip = (c) => ({
  background: c,
  color: getContrastText(c),
})

// ── Shared helpers ────────────────────────────────────────────────────────────
const EVENT_COLORS = ['#3B82F6','#10B981','#F59E0B','#EF4444','#8B5CF6','#EC4899','#06B6D4','#F97316','#84CC16','#6B7280','#14B8A6','#A855F7']
const fmt2 = n => String(n).padStart(2,'0')
const dkey = (y,m,d) => `${y}-${fmt2(m+1)}-${fmt2(d)}`
const makeEvtId  = () => `evt_${Date.now()}_${Math.random().toString(36).slice(2,6)}`

// Hour-axis label — always shows :00 in both formats (1:00, 13:00), never
// the old bare "1a"/"1p" shorthand.
const formatHourLabel = (h, fmt) => {
  if (fmt === '24h') return `${fmt2(h)}:00`
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12}:00 ${h < 12 ? 'am' : 'pm'}`
}
// Deterministic name → swatch color, for auto-assigning a color to a newly
// discovered EventKit system calendar (5.4) — same name always gets the
// same color across launches without needing to persist a mapping.
const hashToColor = (name) => {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0
  return EVENT_COLORS[Math.abs(h) % EVENT_COLORS.length]
}
// "HH:MM" (24h, stored/internal) → display string in the user's chosen format.
const formatTimeLabel = (hhmm, fmt) => {
  const [h, m] = hhmm.split(':').map(Number)
  if (fmt === '24h') return `${fmt2(h)}:${fmt2(m)}`
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12}:${fmt2(m)} ${h < 12 ? 'am' : 'pm'}`
}

function eventsForDateKey(dateKey, events) {
  return events.filter(e => {
    if (e.date === dateKey) return true
    if (!e.recurrence || e.recurrence === 'none') return false
    const base   = new Date(e.date + 'T00:00:00')
    const target = new Date(dateKey + 'T00:00:00')
    if (target <= base) return false
    if (e.recurrenceEndDate && target > new Date(e.recurrenceEndDate + 'T00:00:00')) return false
    const diffDays = Math.round((target - base) / 86400000)
    if (e.recurrence === 'daily')   return true
    if (e.recurrence === 'weekly')  return diffDays % 7 === 0
    if (e.recurrence === 'monthly') return target.getDate() === base.getDate()
    if (e.recurrence === 'yearly')  return target.getDate() === base.getDate() && target.getMonth() === base.getMonth()
    if (e.recurrence === 'custom') {
      const interval = e.customInterval || 1
      const unit = e.customUnit || 'week'
      if (unit === 'day') return diffDays % interval === 0
      if (unit === 'week') {
        const weeksDiff = Math.floor(diffDays / 7)
        if (e.customDays?.length > 0) {
          return e.customDays.includes(target.getDay()) && weeksDiff % interval === 0
        }
        return diffDays % (interval * 7) === 0
      }
      if (unit === 'month') {
        const monthsDiff = (target.getFullYear() * 12 + target.getMonth()) - (base.getFullYear() * 12 + base.getMonth())
        return target.getDate() === base.getDate() && monthsDiff % interval === 0
      }
      if (unit === 'year') {
        return target.getDate() === base.getDate() && target.getMonth() === base.getMonth() && (target.getFullYear() - base.getFullYear()) % interval === 0
      }
    }
    return false
  })
}

// ── EventModal ────────────────────────────────────────────────────────────────
// ── Mini calendar for EventModal date picker ──────────────────────────────────
const _MINI_MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December']
function MiniCalendar({ value, onChange }) {
  const todayKey = new Date().toISOString().slice(0,10)
  const [view, setView] = useState(() => {
    const d = value ? new Date(value+'T00:00:00') : new Date()
    return { y: d.getFullYear(), m: d.getMonth() }
  })
  const { y, m } = view
  const first = new Date(y, m, 1).getDay()
  const dim   = new Date(y, m+1, 0).getDate()
  const CELLS = 35
  const prevMonth = () => { const d=new Date(y,m-1,1); setView({y:d.getFullYear(),m:d.getMonth()}) }
  const nextMonth = () => { const d=new Date(y,m+1,1); setView({y:d.getFullYear(),m:d.getMonth()}) }
  const navBtnStyle = {width:26,height:26,borderRadius:6,border:'1px solid var(--border)',background:'var(--surfaceAlt)',color:'var(--textDim)',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',fontSize:16,lineHeight:1,transition:'background 0.1s,color 0.1s'}
  return (
    <div style={{userSelect:'none',background:'var(--surfaceAlt)',borderRadius:10,padding:10,border:'1px solid var(--border)'}}>
      {/* Month nav */}
      <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:8}}>
        <button onClick={prevMonth} style={navBtnStyle}
          onMouseEnter={e=>{e.currentTarget.style.background='var(--surface)';e.currentTarget.style.color='var(--text)'}}
          onMouseLeave={e=>{e.currentTarget.style.background='var(--surfaceAlt)';e.currentTarget.style.color='var(--textDim)'}}>‹</button>
        <span style={{fontSize:12,fontWeight:700,color:'var(--text)',letterSpacing:'-0.01em'}}>{_MINI_MONTHS[m]} {y}</span>
        <button onClick={nextMonth} style={navBtnStyle}
          onMouseEnter={e=>{e.currentTarget.style.background='var(--surface)';e.currentTarget.style.color='var(--text)'}}
          onMouseLeave={e=>{e.currentTarget.style.background='var(--surfaceAlt)';e.currentTarget.style.color='var(--textDim)'}}>›</button>
      </div>
      {/* Day-of-week headers */}
      <div style={{display:'grid',gridTemplateColumns:'repeat(7,1fr)',marginBottom:3}}>
        {['Su','Mo','Tu','We','Th','Fr','Sa'].map((d,i)=>(
          <div key={i} style={{fontSize:9,fontWeight:700,textAlign:'center',color:'var(--textDim)',padding:'2px 0',textTransform:'uppercase',letterSpacing:'0.04em'}}>{d}</div>
        ))}
      </div>
      {/* Calendar grid */}
      <div style={{display:'grid',gridTemplateColumns:'repeat(7,1fr)',gap:2}}>
        {Array.from({length:CELLS},(_,i)=>{
          const dn = i - first + 1
          const cell = new Date(y, m, dn)
          const dk = `${cell.getFullYear()}-${String(cell.getMonth()+1).padStart(2,'0')}-${String(cell.getDate()).padStart(2,'0')}`
          const inMonth = dn>=1 && dn<=dim
          const isToday = dk===todayKey
          const isSel   = dk===value
          return (
            <div key={i} onClick={()=>inMonth&&onChange(dk)}
              style={{textAlign:'center',fontSize:11,fontWeight:isSel||isToday?700:400,
                padding:'5px 2px',borderRadius:6,cursor:inMonth?'pointer':'default',
                background:isSel?'var(--accent)':isToday?'color-mix(in srgb,var(--accent) 15%,transparent)':'transparent',
                color:isSel?'var(--bg)':isToday?'var(--accent)':inMonth?'var(--text)':'var(--textDim)',
                opacity:inMonth?1:0.35,transition:'background 0.1s'}}>
              {cell.getDate()}
            </div>
          )
        })}
      </div>
    </div>
  )
}

// Exported for the notebook editor's `/event` slash command (5.9) — it
// mounts this exact same popover component pre-filled from parsed text,
// rather than any lighter-weight duplicate, so the two "create an event"
// paths (calendar UI, notebook quick-capture) stay in perfect sync.
export function EventModal({ event, anchor, onSave, onDelete, onClose, onLiveChange, defaultEventDuration = 60, defaultReminderMinutes = null }) {
  const panelRef = useRef()
  const [form, setForm] = useState({
    title:             event?.title             || '',
    date:              event?.date              || new Date().toISOString().slice(0,10),
    startTime:         event?.startTime         || '',
    endTime:           event?.endTime           || '',
    allDay:            event?.allDay            ?? true,
    location:          event?.location          || '',
    meetingUrl:        event?.meetingUrl        || '',
    color:             event?.color             || EVENT_COLORS[0],
    recurrence:        event?.recurrence        || 'none',
    recurrenceEndDate: event?.recurrenceEndDate || '',
    customInterval:    event?.customInterval    || 1,
    customUnit:        event?.customUnit        || 'week',
    customDays:        event?.customDays        || [],
    description:       event?.description       || '',
    reminderMinutes:   event?.id ? (event?.reminderMinutes ?? null) : (event?.reminderMinutes ?? defaultReminderMinutes),
    attendees:         event?.attendees          || [],
    timezone:          event?.timezone           || getHomeTimezone(),
  })
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))
  const isNew = !event?.id
  const [attendeeInput, setAttendeeInput] = useState('')
  const addAttendee = () => {
    const v = attendeeInput.trim()
    if (v && !form.attendees.includes(v)) set('attendees', [...form.attendees, v])
    setAttendeeInput('')
  }
  const removeAttendee = (name) => set('attendees', form.attendees.filter(a => a !== name))
  // Live-preview: the grid has nothing to show for an unsaved new event once
  // the drag ghost drops and this popover opens — keep the parent's preview
  // block in sync with the form as it's edited, so a solid colored block
  // stays visible on the grid the whole time instead of vanishing until Save.
  useEffect(() => { onLiveChange?.(form) }, [form])
  // Date picker starts collapsed — a compact date row expands to the MiniCalendar.
  const [showDatePicker, setShowDatePicker] = useState(false)
  const dateLabel = new Date(form.date + 'T00:00:00')
    .toLocaleDateString('en-US', { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' })

  const openMaps = () => {
    if (!form.location.trim()) return
    const q = encodeURIComponent(form.location.trim())
    // Use the native maps:// scheme so the OS opens Maps.app, not a browser.
    const nativeUrl = `maps://?daddr=${q}`
    import('@tauri-apps/api/core').then(({ invoke }) =>
      invoke('plugin:shell|open', { path: nativeUrl })
    ).catch(() => {})
  }
  // Join — routes through the same Tauri shell-open pattern as openMaps
  // rather than a raw window.open, matching how every other external open
  // in this app is handled.
  const openMeetingUrl = () => {
    if (!form.meetingUrl.trim()) return
    import('@tauri-apps/api/core').then(({ invoke }) =>
      invoke('plugin:shell|open', { path: form.meetingUrl.trim() })
    ).catch(() => {})
  }

  const inputStyle = {
    background: 'var(--surfaceAlt)', border: '1px solid var(--border)', borderRadius: 8,
    color: 'var(--text)', fontSize: 12.5, padding: '6px 10px',
    fontFamily: 'inherit', outline: 'none', width: '100%', boxSizing: 'border-box',
  }
  const rowStyle = { display: 'flex', alignItems: 'center', gap: 9 }
  const iconStyle = { flexShrink: 0, color: 'var(--textDim)', opacity: 0.7 }

  // Anchor-clamped fixed position — falls back to viewport center if no
  // trigger rect was captured (shouldn't happen, but keeps this safe).
  const a = anchor || { x: window.innerWidth/2 - 190, y: window.innerHeight/2 - 260 }
  // Fixed panel size — not auto-height. Previously the popover grew/shrank
  // as fields toggled (all-day off, recurrence set to custom, etc.), so it
  // visibly changed size depending on what a given event happened to have
  // set — jarring, and made it read as an inconsistent component rather
  // than the same UI every time. A constant footprint with its body
  // scrolling internally reads as one stable popover regardless of content,
  // and the extra height/width buys room for a denser field layout.
  const PANEL_W = 380
  const PANEL_H = 560

  // Position + clamp against the fixed panel size — no ResizeObserver
  // needed now that height doesn't change with content; a one-time
  // computation (re-run only when the anchor itself changes) is enough.
  useLayoutEffect(() => {
    const el = panelRef.current
    if (!el) return
    const w = PANEL_W, h = Math.min(PANEL_H, window.innerHeight - 16)
    const left = Math.max(8, Math.min(a.x, window.innerWidth - w - 8))
    const top  = Math.max(8, Math.min(a.y, window.innerHeight - h - 8))
    el.style.left = left + 'px'
    el.style.top  = top + 'px'
    // Origin the scale-in toward the anchor point for a "grows from click" feel.
    el.style.transformOrigin = `${a.x < w ? '10%' : a.x > window.innerWidth - w ? '90%' : '50%'} 0%`
  }, [a.x, a.y])

  // Outside-click + Escape close, same pattern as ContextMenu.jsx/AddPopup.jsx.
  useEffect(() => {
    const onMouseDown = e => { if (panelRef.current && !panelRef.current.contains(e.target)) onClose() }
    const onKeyDown = e => { if (e.key === 'Escape') onClose() }
    setTimeout(() => document.addEventListener('mousedown', onMouseDown), 0)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  return createPortal(
    <>
      <style>{`@keyframes evtPopIn{from{opacity:0;transform:scale(0.96)}to{opacity:1;transform:scale(1)}}`}</style>
      {/* Compact anchored popover — no backdrop dimming, shadcn-popover language */}
      <div ref={panelRef} style={{position:'fixed',width:PANEL_W,height:'min(560px, calc(100vh - 16px))',maxWidth:'calc(100vw - 16px)',zIndex:1000,
        display:'flex',flexDirection:'column',
        background:`color-mix(in srgb, ${form.color} 10%, var(--surfaceAlt) 90%)`,
        backdropFilter:'blur(14px)',WebkitBackdropFilter:'blur(14px)',
        borderRadius:14,
        border:`1px solid color-mix(in srgb, ${form.color} 28%, var(--border))`,
        boxShadow:'0 10px 32px rgba(0,0,0,0.28)',
        animation:'evtPopIn 0.14s cubic-bezier(0.16,1,0.3,1)'}}
        onClick={e=>e.stopPropagation()}>
        {/* Header */}
        <div style={{padding:'12px 14px 10px',borderBottom:`1px solid color-mix(in srgb, ${form.color} 22%, var(--borderSubtle))`,flexShrink:0,display:'flex',alignItems:'center',gap:9}}>
          <button onClick={onClose} style={{width:26,height:26,borderRadius:7,border:'1px solid var(--border)',background:'none',color:'var(--textDim)',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0,transition:'background 0.1s'}}
            onMouseEnter={e=>e.currentTarget.style.background='var(--surfaceAlt)'}
            onMouseLeave={e=>e.currentTarget.style.background='none'}>
            <ChevronLeft size={12} strokeWidth={1.6} />
          </button>
          <input value={form.title} onChange={e=>set('title',e.target.value)} placeholder="Event title" autoFocus
            style={{flex:1,background:'none',border:'none',color:'var(--text)',fontSize:15,fontWeight:700,padding:0,fontFamily:'inherit',outline:'none',letterSpacing:'-0.01em',minWidth:0,caretColor:form.color}}/>
        </div>
        {/* Scrollable body */}
        <div style={{flex:'1 1 auto',minHeight:0,overflowY:'auto',padding:'12px 14px 16px',display:'flex',flexDirection:'column',gap:9}}>
          {/* Date — compact row, expands to the mini calendar */}
          <div style={rowStyle}>
            <Calendar size={14} strokeWidth={1.5} style={iconStyle} />
            <button onClick={()=>setShowDatePicker(v=>!v)}
              style={{...inputStyle,flex:1,textAlign:'left',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'space-between',
                borderColor:showDatePicker?'var(--accent)':'var(--border)'}}>
              {dateLabel}
              <ChevronDown size={10} strokeWidth={1.5} style={{opacity:0.5,transition:'transform 0.15s',transform:showDatePicker?'rotate(180deg)':'none'}} />
            </button>
          </div>
          {showDatePicker && <MiniCalendar value={form.date} onChange={d=>{set('date',d);setShowDatePicker(false)}}/>}
          <div style={{height:1,background:'var(--borderSubtle)',margin:'2px 0'}}/>
          {/* All-day toggle */}
          <div style={{...rowStyle,justifyContent:'space-between'}}>
            <span style={{fontSize:13,color:'var(--text)',display:'flex',alignItems:'center',gap:8}}>
              <Clock size={14} strokeWidth={1.5} style={iconStyle} />
              All day
            </span>
            <button onClick={()=>{
                const turningOff = form.allDay
                if (turningOff && !form.startTime) {
                  // Prefill from the next half-hour, spanning the configured
                  // default duration — same convenience Apple/Google give you
                  // instead of dropping the user into two empty time inputs.
                  const now = new Date()
                  now.setMinutes(now.getMinutes() < 30 ? 30 : 60, 0, 0)
                  const startMin = now.getHours()*60 + now.getMinutes()
                  const endMin = Math.min(23*60+59, startMin + defaultEventDuration)
                  const toHHMM = m => `${fmt2(Math.floor(m/60))}:${fmt2(m%60)}`
                  setForm(f => ({ ...f, allDay:false, startTime:toHHMM(startMin), endTime:toHHMM(endMin) }))
                } else {
                  set('allDay', !form.allDay)
                }
              }}
              style={{width:40,height:22,borderRadius:11,border:'none',cursor:'pointer',position:'relative',padding:0,
                background:form.allDay?'var(--accent)':'var(--borderSubtle)',transition:'background 0.18s'}}>
              <div style={{width:18,height:18,borderRadius:'50%',background:'white',position:'absolute',top:2,
                left:form.allDay?20:2,transition:'left 0.18s',boxShadow:'0 1px 4px rgba(0,0,0,0.25)'}}/>
            </button>
          </div>
          {/* Times */}
          {!form.allDay && (
            <div style={{...rowStyle}}>
              <Clock size={14} strokeWidth={1.5} style={iconStyle} />
              <input type="time" value={form.startTime} onChange={e=>set('startTime',e.target.value)} style={{...inputStyle,flex:1}}/>
              <MoveRight size={12} strokeWidth={1.5} style={{flexShrink:0,opacity:0.4}} />
              <input type="time" value={form.endTime} onChange={e=>set('endTime',e.target.value)} style={{...inputStyle,flex:1}}/>
            </div>
          )}
          {/* Timezone (5.7) — only meaningful for a timed event; an all-day
              event has no wall-clock time to convert. Times above are always
              entered/stored in whatever zone is picked here, not silently
              converted as you type — conversion only happens for display,
              when viewing against a different "home" timezone (see
              convertWallTime, src/lib/timezone.js). */}
          {!form.allDay && (
            <div style={rowStyle}>
              <Globe size={14} strokeWidth={1.5} style={iconStyle} />
              <select value={form.timezone} onChange={e=>set('timezone',e.target.value)} style={{...inputStyle,flex:1,cursor:'pointer'}}>
                {!COMMON_TIMEZONES.includes(form.timezone) && <option value={form.timezone}>{form.timezone}</option>}
                {COMMON_TIMEZONES.map(tz=>(
                  <option key={tz} value={tz}>{tzShortLabel(tz)} (UTC{tzOffsetLabel(tz)})</option>
                ))}
              </select>
            </div>
          )}
          {/* Location + directions */}
          <div style={rowStyle}>
            <MapPin size={14} strokeWidth={1.5} style={iconStyle} />
            <input value={form.location} onChange={e=>set('location',e.target.value)} placeholder="Add location" style={{...inputStyle,flex:1}}/>
            {form.location.trim() && (
              <button onClick={openMaps} title="Get directions"
                style={{width:28,height:28,borderRadius:7,border:'1px solid var(--border)',background:'var(--surfaceAlt)',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0,color:'var(--textDim)',transition:'background 0.1s,color 0.1s'}}
                onMouseEnter={e=>{e.currentTarget.style.background='var(--accent)';e.currentTarget.style.color='var(--bg)'}}
                onMouseLeave={e=>{e.currentTarget.style.background='var(--surfaceAlt)';e.currentTarget.style.color='var(--textDim)'}}>
                <Navigation size={13} strokeWidth={2} />
              </button>
            )}
          </div>
          {/* Meeting URL + Join — same row pattern as Location/directions above */}
          <div style={rowStyle}>
            <Video size={14} strokeWidth={1.5} style={iconStyle} />
            <input value={form.meetingUrl} onChange={e=>set('meetingUrl',e.target.value)} placeholder="Add meeting link" style={{...inputStyle,flex:1}}/>
            {form.meetingUrl.trim() && (
              <button onClick={openMeetingUrl} title="Join"
                style={{width:28,height:28,borderRadius:7,border:'1px solid var(--border)',background:'var(--surfaceAlt)',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0,color:'var(--textDim)',transition:'background 0.1s,color 0.1s'}}
                onMouseEnter={e=>{e.currentTarget.style.background='var(--accent)';e.currentTarget.style.color='var(--bg)'}}
                onMouseLeave={e=>{e.currentTarget.style.background='var(--surfaceAlt)';e.currentTarget.style.color='var(--textDim)'}}>
                <Video size={13} strokeWidth={2} />
              </button>
            )}
          </div>
          {/* Recurrence + Reminder — paired on one row, each a compact
              icon+select. Neither needs full width for its typical value
              ("Weekly", "15 min before"), and pairing them here (rather
              than location+timezone, whose visibility conditions differ)
              saves a full row without hiding either control. */}
          <div style={{...rowStyle,gap:6}}>
            <div style={{...rowStyle,flex:1,minWidth:0}}>
              <RefreshCw size={13} strokeWidth={1.5} style={iconStyle} />
              <select value={form.recurrence} onChange={e=>set('recurrence',e.target.value)} style={{...inputStyle,flex:1,cursor:'pointer',padding:'6px 6px'}}>
                {[['none','Does not repeat'],['daily','Daily'],['weekly','Weekly'],['monthly','Monthly'],['yearly','Yearly'],['custom','Custom…']].map(([v,l])=>(
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
            </div>
            <div style={{...rowStyle,flex:1,minWidth:0}}>
              <Bell size={13} strokeWidth={1.5} style={iconStyle} />
              <select value={form.reminderMinutes===null?'none':String(form.reminderMinutes)}
                onChange={e=>set('reminderMinutes', e.target.value==='none'?null:parseInt(e.target.value))}
                style={{...inputStyle,flex:1,cursor:'pointer',padding:'6px 6px'}}>
                {[['none','No reminder'],['0','At event time'],['5','5 min before'],['15','15 min before'],['60','1 hr before'],['1440','1 day before']].map(([v,l])=>(
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
            </div>
          </div>
          {form.recurrence==='custom' && (
            <div style={{background:'var(--surfaceAlt)',border:'1px solid var(--border)',borderRadius:9,padding:'8px 10px',display:'flex',flexDirection:'column',gap:7}}>
              <div style={{display:'flex',alignItems:'center',gap:6}}>
                <span style={{fontSize:11,color:'var(--textDim)',whiteSpace:'nowrap'}}>Every</span>
                <input type="number" min="1" max="99" value={form.customInterval} onChange={e=>set('customInterval',Math.max(1,parseInt(e.target.value)||1))}
                  style={{...inputStyle,width:46,height:26,padding:'0 6px',textAlign:'center',flexShrink:0}}/>
                <select value={form.customUnit} onChange={e=>set('customUnit',e.target.value)} style={{...inputStyle,flex:1,height:26,padding:'0 6px',cursor:'pointer'}}>
                  <option value="day">day(s)</option>
                  <option value="week">week(s)</option>
                  <option value="month">month(s)</option>
                  <option value="year">year(s)</option>
                </select>
              </div>
              {form.customUnit==='week' && (
                <div style={{display:'flex',gap:4}}>
                  {[['S',0],['M',1],['T',2],['W',3],['T',4],['F',5],['S',6]].map(([lbl,d])=>{
                    const active = form.customDays.includes(d)
                    return (
                      <button key={d} onClick={()=>set('customDays',active?form.customDays.filter(x=>x!==d):[...form.customDays,d].sort())}
                        style={{flex:1,height:26,borderRadius:7,border:`1px solid ${active?'var(--accent)':'var(--border)'}`,
                          background:active?'var(--accent)':'var(--surface)',color:active?'var(--bg)':'var(--textDim)',
                          fontSize:10,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>
                        {lbl}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}
          {form.recurrence!=='none' && (
            <div style={rowStyle}>
              <Calendar size={14} strokeWidth={1.5} style={iconStyle} />
              <input type="date" value={form.recurrenceEndDate} onChange={e=>set('recurrenceEndDate',e.target.value)}
                style={{...inputStyle,flex:1}} placeholder="Recurrence end date"/>
            </div>
          )}
          {/* Color — single row of circle swatches (sketch-picker language) */}
          <div style={rowStyle}>
            <Palette size={14} strokeWidth={1.5} style={iconStyle} />
            <div style={{display:'flex',flexWrap:'wrap',gap:7,flex:1,alignItems:'center'}}>
              {EVENT_COLORS.map(c=>(
                <button key={c} onClick={()=>set('color',c)} title={c}
                  style={{width:18,height:18,borderRadius:'50%',background:c,cursor:'pointer',padding:0,border:'none',
                    boxShadow:form.color===c?`0 0 0 2px var(--surface),0 0 0 3.5px ${c}`:'none',
                    transform:form.color===c?'scale(1.15)':'scale(1)',transition:'all 0.12s'}}/>
              ))}
            </div>
          </div>
          {/* Attendees — descriptive-only (names/emails typed in, no live
              sync, no RSVP tracking). Round-trips through .ics ATTENDEE
              lines so external calendar apps see who was invited even
              though Gnos itself doesn't manage responses. */}
          <div style={rowStyle}>
            <Users size={14} strokeWidth={1.5} style={iconStyle} />
            <div style={{flex:1,display:'flex',flexDirection:'column',gap:6}}>
              {form.attendees.length > 0 && (
                <div style={{display:'flex',flexWrap:'wrap',gap:5}}>
                  {form.attendees.map(a => (
                    <span key={a} style={{display:'flex',alignItems:'center',gap:4,fontSize:11,fontWeight:600,
                      padding:'3px 6px 3px 9px',borderRadius:12,background:'var(--surfaceAlt)',border:'1px solid var(--border)',color:'var(--text)'}}>
                      {a}
                      <button onClick={()=>removeAttendee(a)} style={{background:'none',border:'none',color:'var(--textDim)',cursor:'pointer',display:'flex',padding:0}}>
                        <X size={10} strokeWidth={2.2} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <input value={attendeeInput} onChange={e=>setAttendeeInput(e.target.value)}
                onKeyDown={e=>{ if(e.key==='Enter'||e.key===','){ e.preventDefault(); addAttendee() } }}
                onBlur={addAttendee}
                placeholder="Add attendee (name or email), press Enter"
                style={inputStyle}/>
            </div>
          </div>
          {/* Description */}
          <div style={rowStyle}>
            <AlignLeft size={14} strokeWidth={1.5} style={{...iconStyle,alignSelf:'flex-start',marginTop:7}} />
            <textarea value={form.description} onChange={e=>set('description',e.target.value)} placeholder="Add notes" rows={2}
              style={{...inputStyle,flex:1,resize:'none',lineHeight:1.55}}/>
          </div>
        </div>
        {/* Footer */}
        <div style={{padding:'10px 14px 12px',borderTop:`1px solid color-mix(in srgb, ${form.color} 22%, var(--borderSubtle))`,flexShrink:0,display:'flex',gap:8}}>
          {!isNew && (
            <button onClick={onDelete}
              style={{padding:'9px 16px',borderRadius:10,border:'1px solid rgba(248,81,73,0.3)',background:'rgba(248,81,73,0.06)',color:'#f85149',cursor:'pointer',fontSize:13,fontWeight:600,fontFamily:'inherit',transition:'background 0.12s',flexShrink:0}}
              onMouseEnter={e=>e.currentTarget.style.background='rgba(248,81,73,0.14)'}
              onMouseLeave={e=>e.currentTarget.style.background='rgba(248,81,73,0.06)'}>
              Delete
            </button>
          )}
          <button onClick={()=>form.title.trim()&&onSave(form)} disabled={!form.title.trim()}
            style={{flex:1,padding:'10px',borderRadius:10,border:'none',
              background:form.title.trim()?'var(--accent)':'var(--surfaceAlt)',
              color:form.title.trim()?'#fff':'var(--textDim)',
              cursor:form.title.trim()?'pointer':'default',fontSize:13,fontWeight:700,
              fontFamily:'inherit',transition:'opacity 0.12s',opacity:form.title.trim()?1:0.45}}>
            {isNew ? 'Create Event' : 'Save Changes'}
          </button>
        </div>
      </div>
    </>,
    document.body
  )
}

// ── MonthYearPicker ───────────────────────────────────────────────────────────
const _CAL_MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
function MonthYearPicker({ viewDate, onSelect, onClose }) {
  const [pickerYear, setPickerYear] = useState(viewDate.getFullYear())
  const curMonth = viewDate.getMonth()
  const curYear  = viewDate.getFullYear()
  return (
    <div style={{position:'absolute',top:44,left:0,zIndex:50,
      background:'color-mix(in srgb, var(--surfaceAlt) 78%, transparent)',
      backdropFilter:'blur(14px)',WebkitBackdropFilter:'blur(14px)',
      border:'none',borderRadius:12,padding:14,
      width:260,userSelect:'none'}}
      onMouseDown={e=>e.stopPropagation()}>
      {/* Backdrop click to close */}
      <div style={{position:'fixed',inset:0,zIndex:-1}} onClick={onClose}/>
      {/* Year row */}
      <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:12}}>
        <button onClick={()=>setPickerYear(y=>y-1)}
          style={{width:26,height:26,borderRadius:6,border:'1px solid var(--border)',background:'var(--surfaceAlt)',color:'var(--textDim)',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',transition:'background 0.1s'}}
          onMouseEnter={e=>e.currentTarget.style.background='var(--border)'}
          onMouseLeave={e=>e.currentTarget.style.background='var(--surfaceAlt)'}><ChevronLeft size={14} strokeWidth={2}/></button>
        <span style={{fontSize:15,fontWeight:700,color:'var(--text)'}}>{pickerYear}</span>
        <button onClick={()=>setPickerYear(y=>y+1)}
          style={{width:26,height:26,borderRadius:6,border:'1px solid var(--border)',background:'var(--surfaceAlt)',color:'var(--textDim)',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',transition:'background 0.1s'}}
          onMouseEnter={e=>e.currentTarget.style.background='var(--border)'}
          onMouseLeave={e=>e.currentTarget.style.background='var(--surfaceAlt)'}><ChevronRight size={14} strokeWidth={2}/></button>
      </div>
      {/* Month grid */}
      <div style={{display:'grid',gridTemplateColumns:'repeat(4,1fr)',gap:4}}>
        {_CAL_MONTHS.map((lbl,mi)=>{
          const isCur = mi===curMonth && pickerYear===curYear
          return (
            <button key={mi} onClick={()=>onSelect(pickerYear,mi)}
              style={{padding:'7px 4px',borderRadius:7,border:'none',cursor:'pointer',fontSize:12,fontWeight:isCur?700:500,
                background:isCur?'var(--accent)':'var(--surfaceAlt)',
                color:isCur?'#fff':'var(--text)',transition:'background 0.12s,color 0.12s'}}
              onMouseEnter={e=>{ if(!isCur){e.currentTarget.style.background='var(--border)'}}}
              onMouseLeave={e=>{ if(!isCur){e.currentTarget.style.background='var(--surfaceAlt)'}}}>
              {lbl}
            </button>
          )
        })}
      </div>
    </div>
  )
}

// ── Event search popover ────────────────────────────────────────────────────
// Triggered from the titlebar (App.jsx), not the calendar card — portaled to
// document.body and positioned from `anchor` (the titlebar button's own
// screen rect, captured at click time) rather than a CSS-relative parent,
// since the button that opens this now lives in a different part of the DOM
// tree entirely. Filters the flat events array by title/location/description
// substring, jump-to-event on click.
function CalendarSearchPopover({ query, onQueryChange, results, onPick, onClose, timeFormat, anchor }) {
  const ref = useRef()
  const inputRef = useRef()
  useEffect(() => { inputRef.current?.focus() }, [])
  useEffect(() => {
    const onMouseDown = e => { if (ref.current && !ref.current.contains(e.target)) onClose() }
    const onKeyDown = e => { if (e.key === 'Escape') onClose() }
    setTimeout(() => document.addEventListener('mousedown', onMouseDown), 0)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])
  const POPOVER_W = 300
  const left = Math.max(8, Math.min(anchor?.x ?? 8, window.innerWidth - POPOVER_W - 8))
  const top  = anchor?.y ?? 60
  return createPortal(
    <div ref={ref} style={{position:'fixed',left,top,zIndex:1000,width:POPOVER_W,
      background:'color-mix(in srgb, var(--surfaceAlt) 92%, transparent)',backdropFilter:'blur(14px)',WebkitBackdropFilter:'blur(14px)',
      border:'1px solid var(--border)',borderRadius:12,boxShadow:'0 10px 32px rgba(0,0,0,0.28)',overflow:'hidden'}}
      onClick={e=>e.stopPropagation()}>
      <div style={{display:'flex',alignItems:'center',gap:8,padding:'9px 10px',borderBottom:'1px solid var(--borderSubtle)'}}>
        <Search size={13} strokeWidth={1.8} style={{opacity:0.6,flexShrink:0,color:'var(--textDim)'}} />
        <input ref={inputRef} value={query} onChange={e=>onQueryChange(e.target.value)}
          placeholder="Search events…"
          style={{flex:1,background:'none',border:'none',color:'var(--text)',fontSize:13,outline:'none',fontFamily:'inherit',minWidth:0}} />
        {query && (
          <button onClick={()=>onQueryChange('')} style={{background:'none',border:'none',color:'var(--textDim)',cursor:'pointer',display:'flex',padding:0,flexShrink:0}}>
            <X size={13} strokeWidth={1.8} />
          </button>
        )}
      </div>
      {query.trim() && (
        <div style={{maxHeight:280,overflowY:'auto'}}>
          {results.length === 0 ? (
            <div style={{padding:'14px 10px',fontSize:12,color:'var(--textDim)',textAlign:'center'}}>No matching events</div>
          ) : results.map(ev => (
            <button key={ev.id} onClick={()=>onPick(ev)}
              style={{display:'flex',flexDirection:'column',gap:1,width:'100%',textAlign:'left',padding:'7px 10px',
                border:'none',borderBottom:'1px solid var(--borderSubtle)',background:'none',cursor:'pointer',fontFamily:'inherit'}}
              onMouseEnter={e=>e.currentTarget.style.background='var(--surface)'}
              onMouseLeave={e=>e.currentTarget.style.background='none'}>
              <div style={{display:'flex',alignItems:'center',gap:6}}>
                <span style={{width:7,height:7,borderRadius:'50%',background:ev.color||'var(--accent)',flexShrink:0}} />
                <span style={{fontSize:12,fontWeight:600,color:'var(--text)',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{ev.title}</span>
              </div>
              <span style={{fontSize:10,color:'var(--textDim)',paddingLeft:13}}>
                {new Date(ev.date+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})}
                {!ev.allDay && ev.startTime ? ` · ${formatTimeLabel(ev.startTime, timeFormat)}` : ''}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>,
    document.body
  )
}

// ── Calendar management sidebar (5.4) ───────────────────────────────────────
// Push-panel, not an overlay popover — slides in alongside the grid inside
// the calendar card and the grid shrinks to make room, same visual language
// as the app's main SideNav (surface color, border, slide transition) but
// scoped to just this card rather than the global sidebar. Lists every
// registered calendar (the app-native 'default', any user-created ones like
// "Work"/"School", holidays imports, and auto-discovered EventKit system
// calendars) with a visibility checkbox, plus create/rename/recolor/delete
// for user-created ones. 'default' and system (EventKit) calendars can't be
// deleted — 'default' because events with no calendarId resolve to it,
// system because they're a live mirror of macOS Calendar.app, not owned here.
function CalendarSidebar({ calendars, onToggle, onAdd, onRename, onRecolor, onDelete, open }) {
  const [editingId, setEditingId] = useState(null) // calendar id currently being renamed/recolored
  const [nameDraft, setNameDraft] = useState('')
  const [adding, setAdding] = useState(false)
  const [newName, setNewName] = useState('')
  const [colorPickerId, setColorPickerId] = useState(null)
  const nameInputRef = useRef()

  useEffect(() => { if (editingId != null) nameInputRef.current?.focus() }, [editingId])
  useEffect(() => { if (adding) nameInputRef.current?.focus() }, [adding])

  const startAdd = () => { setAdding(true); setNewName(''); setEditingId(null) }
  const commitAdd = () => {
    const name = newName.trim()
    if (name) onAdd({ id: `cal_${Date.now()}_${Math.random().toString(36).slice(2,6)}`, name, color: EVENT_COLORS[calendars.length % EVENT_COLORS.length], visible: true })
    setAdding(false); setNewName('')
  }
  const startRename = (cal) => { setEditingId(cal.id); setNameDraft(cal.name) }
  const commitRename = (cal) => {
    const name = nameDraft.trim()
    if (name && name !== cal.name) onRename(cal.id, name)
    setEditingId(null)
  }

  return (
    // Width is the one layout-affecting property that can't be swapped for
    // transform/opacity here: this is a genuine push-panel (per user
    // request) — the grid beside it must reflow to make room, which by
    // definition needs a layout animation, not a compositor-only one.
    // `contain:layout` scopes the reflow cost to this subtree so it doesn't
    // force a wider layout pass on the rest of the card while animating.
    <div style={{width:open?200:0,flexShrink:0,overflow:'hidden',transition:'width 0.18s cubic-bezier(0.4,0,0.2,1)',
      contain:'layout',
      borderRight:open?'1px solid var(--border)':'none',display:'flex',flexDirection:'column'}}>
      <div style={{width:200,padding:'2px 6px 10px',display:'flex',flexDirection:'column',gap:1,overflowY:'auto',flex:1}}>
        <div style={{fontSize:10,fontWeight:700,color:'var(--textDim)',textTransform:'uppercase',letterSpacing:'0.06em',padding:'6px 8px 4px'}}>Calendars</div>
        {calendars.map(cal => {
          const canManage = cal.id !== 'default' && !cal.system
          const isEditing = editingId === cal.id
          return (
            <div key={cal.id} style={{display:'flex',alignItems:'center',gap:7,padding:'5px 8px',borderRadius:7,
              position:'relative'}}
              onMouseEnter={e=>e.currentTarget.querySelector('.cal-row-actions')?.style.setProperty('opacity','1')}
              onMouseLeave={e=>e.currentTarget.querySelector('.cal-row-actions')?.style.setProperty('opacity','0')}>
              <button onClick={()=>onToggle(cal.id)} title={cal.visible!==false?'Hide':'Show'}
                style={{width:14,height:14,borderRadius:4,flexShrink:0,display:'flex',alignItems:'center',justifyContent:'center',
                  border:'none',cursor:'pointer',padding:0,
                  background:cal.visible!==false?cal.color:'none',boxShadow:cal.visible!==false?'none':`inset 0 0 0 1.5px var(--border)`}}>
                {cal.visible!==false && <Check size={10} strokeWidth={3} color="#fff" />}
              </button>
              {isEditing ? (
                <input ref={nameInputRef} value={nameDraft} onChange={e=>setNameDraft(e.target.value)}
                  onBlur={()=>commitRename(cal)}
                  onKeyDown={e=>{ if(e.key==='Enter') commitRename(cal); if(e.key==='Escape') setEditingId(null) }}
                  style={{flex:1,minWidth:0,fontSize:12,background:'var(--surfaceAlt)',border:'1px solid var(--accent)',
                    borderRadius:5,padding:'2px 5px',color:'var(--text)',fontFamily:'inherit',outline:'none'}}/>
              ) : (
                <span onDoubleClick={()=>canManage&&startRename(cal)}
                  style={{fontSize:12,color:'var(--text)',flex:1,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',
                  opacity:cal.visible!==false?1:0.5,cursor:canManage?'text':'default'}}>{cal.name}</span>
              )}
              {cal.system && <span style={{fontSize:8,color:'var(--textDim)',opacity:0.6,flexShrink:0}}>Mac</span>}
              {canManage && !isEditing && (
                <div className="cal-row-actions" style={{display:'flex',gap:2,opacity:0,transition:'opacity 0.1s',flexShrink:0}}>
                  <button onClick={()=>setColorPickerId(v=>v===cal.id?null:cal.id)} title="Color"
                    style={{width:18,height:18,borderRadius:4,border:'none',background:'none',color:'var(--textDim)',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center'}}>
                    <Palette size={10} strokeWidth={1.8} />
                  </button>
                  <button onClick={()=>startRename(cal)} title="Rename"
                    style={{width:18,height:18,borderRadius:4,border:'none',background:'none',color:'var(--textDim)',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center'}}>
                    <Pencil size={10} strokeWidth={1.8} />
                  </button>
                  <button onClick={()=>{ if(confirm(`Delete "${cal.name}"? Its events move to the default calendar.`)) onDelete(cal.id) }} title="Delete"
                    style={{width:18,height:18,borderRadius:4,border:'none',background:'none',color:'var(--textDim)',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center'}}>
                    <Trash2 size={10} strokeWidth={1.8} />
                  </button>
                </div>
              )}
              {colorPickerId === cal.id && (
                <div style={{position:'absolute',top:'100%',right:8,zIndex:10,display:'flex',gap:4,padding:6,
                  background:'var(--surfaceAlt)',border:'1px solid var(--border)',borderRadius:8,boxShadow:'0 6px 18px rgba(0,0,0,0.25)'}}
                  onMouseLeave={()=>setColorPickerId(null)}>
                  {EVENT_COLORS.map(c=>(
                    <button key={c} onClick={()=>{onRecolor(cal.id,c);setColorPickerId(null)}}
                      style={{width:16,height:16,borderRadius:'50%',border:'none',background:c,cursor:'pointer',
                        boxShadow:cal.color===c?'0 0 0 2px var(--surfaceAlt),0 0 0 3.5px var(--accent)':'none'}}/>
                  ))}
                </div>
              )}
            </div>
          )
        })}
        {adding ? (
          <div style={{display:'flex',alignItems:'center',gap:7,padding:'5px 8px'}}>
            <div style={{width:14,height:14,borderRadius:4,flexShrink:0,background:EVENT_COLORS[calendars.length % EVENT_COLORS.length]}}/>
            <input ref={nameInputRef} value={newName} onChange={e=>setNewName(e.target.value)}
              placeholder="Calendar name" onBlur={commitAdd}
              onKeyDown={e=>{ if(e.key==='Enter') commitAdd(); if(e.key==='Escape'){setAdding(false);setNewName('')} }}
              style={{flex:1,minWidth:0,fontSize:12,background:'var(--surfaceAlt)',border:'1px solid var(--accent)',
                borderRadius:5,padding:'2px 5px',color:'var(--text)',fontFamily:'inherit',outline:'none'}}/>
          </div>
        ) : (
          <button onClick={startAdd}
            style={{display:'flex',alignItems:'center',gap:7,padding:'6px 8px',borderRadius:7,border:'none',background:'none',
              cursor:'pointer',fontFamily:'inherit',textAlign:'left',color:'var(--textDim)',fontSize:12,marginTop:4}}
            onMouseEnter={e=>e.currentTarget.style.background='var(--surfaceAlt)'}
            onMouseLeave={e=>e.currentTarget.style.background='none'}>
            <Plus size={13} strokeWidth={2} />
            New calendar
          </button>
        )}
      </div>
    </div>
  )
}

// ── Year grid (5.8) ──────────────────────────────────────────────────────────
// Hoisted to module scope (not defined inline inside FullCalendar) so React
// can reconcile it across renders instead of remounting a brand-new
// component identity every time — an inline `const YearGrid = () => {...}`
// inside FullCalendar's body is a fresh function on every render, which
// React treats as a fresh component type, tearing down and recreating any
// child state/effects (this bit TimeGrid especially — see its own comment)
// on every single parent re-render (e.g. every event add/edit/drag tick).
// 12 small non-interactive mini-months, a dot per day that has events (no
// room to list them at this scale). Click a day to jump into month view at
// that date; click a month name to jump into it directly.
const YEAR_MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December']
function YearGrid({ viewDate, todayKey, allEventsForDate, setViewMode, setViewDate, fullHeight }) {
  const y = viewDate.getFullYear()
  const goToDay = (year, mo, day) => { setViewMode('day'); setViewDate(new Date(year, mo, day)) }
  const goToMonth = (mo) => { setViewMode('month'); setViewDate(new Date(y, mo, 1)) }
  return (
    <div style={{display:'grid',gridTemplateColumns:'repeat(4,1fr)',gridTemplateRows:'repeat(3,1fr)',gap:14,
      ...(fullHeight?{flex:1,minHeight:0}:{})}}>
      {YEAR_MONTHS.map((label, mo) => {
        const first = new Date(y, mo, 1).getDay()
        const dim   = new Date(y, mo+1, 0).getDate()
        const CELLS = 42
        return (
          <div key={mo} style={{background:'var(--surfaceAlt)',border:'1px solid var(--border)',borderRadius:10,padding:'10px 12px 12px',
            display:'flex',flexDirection:'column',minHeight:0}}>
            <button onClick={()=>goToMonth(mo)}
              style={{width:'100%',textAlign:'left',background:'none',border:'none',cursor:'pointer',padding:'0 0 8px',flexShrink:0,
                fontSize:14,fontWeight:700,color:'var(--text)',fontFamily:'inherit'}}>
              {label}
            </button>
            <div style={{display:'grid',gridTemplateColumns:'repeat(7,1fr)',marginBottom:4,flexShrink:0}}>
              {['S','M','T','W','T','F','S'].map((d,i)=>(
                <div key={i} style={{fontSize:10,fontWeight:700,textAlign:'center',color:'var(--textDim)',opacity:0.6}}>{d}</div>
              ))}
            </div>
            <div style={{display:'grid',gridTemplateColumns:'repeat(7,1fr)',gridAutoRows:'1fr',gap:2,flex:1,minHeight:0}}>
              {Array.from({length:CELLS},(_,i)=>{
                const dn = i - first + 1
                const inMonth = dn>=1 && dn<=dim
                if (!inMonth) return <div key={i}/>
                const dk = dkey(y, mo, dn)
                const isToday = dk === todayKey
                const hasEvents = allEventsForDate(dk).length > 0
                return (
                  <div key={i} onClick={()=>goToDay(y,mo,dn)}
                    style={{display:'flex',alignItems:'center',justifyContent:'center',fontSize:12,borderRadius:5,cursor:'pointer',position:'relative',
                      fontWeight:isToday?700:400,
                      background:isToday?'var(--accent)':'transparent',
                      color:isToday?'#fff':'var(--text)'}}>
                    {dn}
                    {hasEvents && !isToday && (
                      <div style={{position:'absolute',bottom:2,left:'50%',transform:'translateX(-50%)',
                        width:3,height:3,borderRadius:'50%',background:'var(--accent)'}}/>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ── Month grid (always 5 weeks = 35 cells, overflow dates clickable) ─────────
// Also hoisted to module scope — same reconciliation-vs-remount reasoning as
// YearGrid above.
function MonthGrid({ viewDate, todayKey, allEventsForDate, setViewMode, setViewDate, setEditingEvent, fullHeight, calendarTimeFormat, toHomeTzTime, persist }) {
  const y=viewDate.getFullYear(), mo=viewDate.getMonth()
  const first=new Date(y,mo,1).getDay(), dim=new Date(y,mo+1,0).getDate()
  // Most months need 5 rows; one that starts late in the week needs 6.
  const ROWS = Math.max(5, Math.ceil((first + dim) / 7))
  const CELLS = ROWS * 7
  // A click opens the day, a double-click adds an event to it. Wait briefly on
  // the first click, or the second would land in the day view that replaced us.
  const clickTimer = useRef(null)
  useEffect(() => () => clearTimeout(clickTimer.current), [])
  // Month-view drag-to-reschedule (5.6) — simpler than the time-grid
  // version: no time-of-day math, just reassigning `date`. Native HTML5
  // drag-and-drop rather than pointer-tracking, since there's no
  // continuous ghost-follows-cursor visual needed here, only "which cell
  // did this land on."
  const [dragOverKey, setDragOverKey] = useState(null)
  const rescheduleEvent = async (evId, newDateKey) => {
    const current = useAppStore.getState().calendarEvents
    await persist(current.map(e => e.id === evId ? { ...e, date: newDateKey } : e))
  }
  // Option-drag duplicate for month-view HTML5 DnD. Modifier-key state on
  // `dragstart` is unreliable cross-browser, but `drop`'s native DragEvent
  // does carry a trustworthy `altKey` — so the duplicate-vs-move decision
  // is made here, at drop time, not at drag-start.
  const duplicateEvent = async (evId, newDateKey) => {
    const current = useAppStore.getState().calendarEvents
    const src = current.find(e => e.id === evId)
    if (!src) return
    const { id: _id, createdAt: _c, source: _s, ...rest } = src
    await persist([...current, { ...rest, id: makeEvtId(), createdAt: Date.now(), source: 'app', date: newDateKey }])
  }
  return (
    <div style={fullHeight?{flex:1,display:'flex',flexDirection:'column',minHeight:0}:{}}>
      {/* Day-of-week header */}
      <div style={{display:'grid',gridTemplateColumns:'repeat(7,1fr)',gap:0,marginBottom:4,flexShrink:0}}>
        {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d=>(
          <div key={d} style={{fontSize:10,fontWeight:700,color:'var(--textDim)',textAlign:'center',padding:'4px 0 5px',textTransform:'uppercase',letterSpacing:'0.06em'}}>{d}</div>
        ))}
      </div>
      {/* Week rows — gap creates visible grid lines */}
      <div style={{display:'grid',gridTemplateColumns:'repeat(7,1fr)',gap:1,
        background:'var(--border)',borderRadius:6,overflow:'hidden',
        ...(fullHeight?{flex:1,gridTemplateRows:`repeat(${ROWS},1fr)`,minHeight:0}:{gridTemplateRows:`repeat(${ROWS},minmax(72px,auto))`})
      }}>
        {Array.from({length:CELLS},(_,i)=>{
          const dn=i-first+1
          const cell=new Date(y,mo,dn) // JS handles negative/overflow day nums
          const dk2=dkey(cell.getFullYear(),cell.getMonth(),cell.getDate())
          const inMonth=dn>=1&&dn<=dim
          const evts=allEventsForDate(dk2)
          const isToday=dk2===todayKey
          const handleClick=()=>{
            if(inMonth){
              setViewMode('day')
              setViewDate(new Date(cell.getFullYear(),cell.getMonth(),cell.getDate()))
            } else {
              setViewDate(new Date(cell.getFullYear(),cell.getMonth(),1))
            }
          }
          return (
            <div key={i}
              onClick={() => { clearTimeout(clickTimer.current); clickTimer.current = setTimeout(handleClick, 220) }}
              onDoubleClick={e => {
                clearTimeout(clickTimer.current)
                setEditingEvent({ event:{ date:dk2 }, isNew:true, anchor:{ x:e.clientX, y:e.clientY } })
              }}
              onDragOver={e=>{ if(e.dataTransfer.types.includes('text/gnos-event-id')){ e.preventDefault(); setDragOverKey(dk2) } }}
              onDragLeave={()=>setDragOverKey(k=>k===dk2?null:k)}
              onDrop={e=>{
                e.preventDefault(); setDragOverKey(null)
                const evId = e.dataTransfer.getData('text/gnos-event-id')
                if (evId) { if (e.altKey) duplicateEvent(evId, dk2); else rescheduleEvent(evId, dk2) }
              }}
              style={{padding:'5px 5px 4px',cursor:'pointer',overflow:'hidden',
                background:dragOverKey===dk2?'color-mix(in srgb,var(--accent) 14%,var(--surface))':isToday?'color-mix(in srgb,var(--accent) 6%,var(--surface))':inMonth?'var(--surface)':'var(--surfaceAlt)',
                outline:dragOverKey===dk2?'2px solid var(--accent)':'none',outlineOffset:-2,
                transition:'background 0.1s',opacity:inMonth?1:0.55,
                ...(fullHeight?{minHeight:0}:{minHeight:72})}}>
              <div style={{width:22,height:22,borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',marginBottom:3,
                background:isToday?'var(--accent)':'none',
                fontSize:11,fontWeight:isToday?700:inMonth?500:400,
                color:isToday?'#fff':inMonth?'var(--text)':'var(--textDim)'}}>
                {cell.getDate()}
              </div>
              {evts.slice(0,3).map(ev=>{
                const draggable = !ev.readOnly && ev.source!=='notebook'
                return (
                  <div key={ev.id}
                    draggable={draggable}
                    onDragStart={e=>{ if(!draggable){e.preventDefault();return} e.dataTransfer.setData('text/gnos-event-id', ev.id); e.dataTransfer.effectAllowed='move' }}
                    onDoubleClick={e=>e.stopPropagation()}
                    onClick={e=>{e.stopPropagation();draggable&&setEditingEvent({event:ev,isNew:false,anchor:{x:e.clientX,y:e.clientY}})}}
                    style={{fontSize:10,lineHeight:1.3,padding:'1px 5px',borderRadius:3,marginBottom:1,
                      ...eventChip(ev.color||'var(--accent)'),whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',
                      cursor:draggable?'grab':'default',fontWeight:600,display:'flex',alignItems:'center',gap:3}}>
                    {ev.meetingUrl&&<Video size={9} strokeWidth={2.2} style={{flexShrink:0,opacity:0.9}} onClick={e=>{e.stopPropagation();import('@tauri-apps/api/core').then(({invoke})=>invoke('plugin:shell|open',{path:ev.meetingUrl})).catch(()=>{})}}/>}
                    <span style={{overflow:'hidden',textOverflow:'ellipsis'}}>{!ev.allDay&&ev.startTime&&<span style={{opacity:0.85}}>{formatTimeLabel(toHomeTzTime(ev).startTime, calendarTimeFormat)} </span>}{ev.title}</span>
                  </div>
                )
              })}
              {evts.length>3&&<div style={{fontSize:9,color:'var(--textDim)',padding:'0 2px'}}>+{evts.length-3}</div>}
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ── Time grid (week / day) ────────────────────────────────────────────────────
// Also hoisted to module scope — this is the one whose remount-every-render
// jitter was actually visible: its slotH state (dynamic px-per-hour when
// fullHeight) and the ResizeObserver that drives it were being torn down and
// recreated on every FullCalendar re-render, snapping the grid back to the
// 52px default before the observer fired again and corrected it. As a
// stable top-level component, React now reconciles it in place across
// re-renders (props change, but it's the same component instance), so
// slotH/the observer persist exactly as intended.
function TimeGrid({ days, fullHeight: fh, calendarStartHour, calendarEndHour, calendarTimeFormat, homeTz, hourSpacing,
  toHomeTzTime, editingEvent, liveForm, setEditingEvent, setViewMode, setViewDate, allEventsForDate, persist }) {
  const gridRef  = useRef()
  const dragRef2 = useRef(null)
  const [localDrag, setLocalDrag] = useState(null)
  // 'consistent' — fixed px/hour regardless of calendarStartHour/EndHour;
  // a wide range (e.g. 0-24) scrolls instead of squeezing every row down to
  // fit the viewport. 'proportional' — the old behavior: hour rows always
  // stretch/shrink (via the ResizeObserver below) so the full visible range
  // fits on screen with no scrolling, at whatever row height that implies.
  const isConsistent = hourSpacing !== 'proportional'
  const CONSISTENT_SLOT_H = 52
  const [slotH, setSlotH]  = useState(CONSISTENT_SLOT_H)  // px per hour, dynamic only in proportional mode
  const HOURS = Array.from({length: calendarEndHour - calendarStartHour}, (_,i) => i + calendarStartHour)
  // Drag-to-reschedule / drag-to-resize an EXISTING event (5.6). Same-day
  // only for v1 — the drag can move the event earlier/later within its
  // own day column but not across a day-column boundary (cross-day drag
  // is a real fast-follow, not built here per the plan's own scoping).
  // `moveRef`/[eventDrag] track it the same way dragRef2/localDrag track
  // drag-to-create; kept as a separate pair so the two gestures (create
  // on empty grid space vs. move/resize an existing block) never fight
  // over the same state.
  const moveRef = useRef(null)
  const [eventDrag, setEventDrag] = useState(null) // { id, dateKey, mode:'move'|'resize', startSlot, endSlot, deltaSlots }

  // All-day strip height is reserved UNIFORMLY across every column whenever
  // ANY visible day has an all-day event/live-preview — not per-column — so
  // no single day having one can push just that column's hour-grid out of
  // alignment with its siblings, the time-label column, or the pointer math
  // below (getSlot/onPointerDown, which share this same vertical offset).
  const editingIdTop = editingEvent?.event?.id
  const anyAllDayRow = days.some(({dateKey}) =>
    allEventsForDate(dateKey).some(e => (e.allDay || !e.startTime) && e.id!==editingIdTop)
    || (liveForm && liveForm.date===dateKey && liveForm.allDay))
  const ALLDAY_ROW_H = 22
  const HEADER_H = 28 + (anyAllDayRow ? ALLDAY_ROW_H : 0)
  // Proportional mode only: resize slotH to fill the container so the full
  // hour range always fits with no scrolling. Consistent mode skips this
  // entirely — slotH stays fixed at CONSISTENT_SLOT_H and the grid scrolls
  // instead (same as the non-fullHeight embedded case always did).
  useEffect(() => {
    if (isConsistent) { setSlotH(CONSISTENT_SLOT_H); return }
    if (!fh || !gridRef.current) return
    const obs = new ResizeObserver(entries => {
      const h = entries[0].contentRect.height
      const newH = Math.max(24, Math.floor((h - HEADER_H) / HOURS.length))
      setSlotH(newH)
    })
    obs.observe(gridRef.current)
    return () => obs.disconnect()
  }, [fh, HOURS.length, HEADER_H, isConsistent])

  // 15-minute slots derived from slotH
  const PX_PER_SLOT = slotH / 4
  const startSlot = calendarStartHour * 4
  const endSlot   = calendarEndHour * 4 - 1
  const getSlot = (clientY) => {
    const el = gridRef.current
    if (!el) return startSlot
    const rect = el.getBoundingClientRect()
    const relY = Math.max(0, clientY - rect.top + el.scrollTop - HEADER_H)
    return Math.max(startSlot, Math.min(endSlot, startSlot + Math.floor(relY / PX_PER_SLOT)))
  }
  const slotToTime = (slot) => `${fmt2(Math.floor(slot/4))}:${fmt2((slot%4)*15)}`

  const onPointerDown = (e, dateKey) => {
    if (e.button !== 0) return
    e.preventDefault()
    const s = getSlot(e.clientY)
    dragRef2.current = { dateKey, startH: s, endH: s }
    setLocalDrag({ ...dragRef2.current })
    const onMove = (ev) => {
      if (!dragRef2.current) return
      const s2 = getSlot(ev.clientY)
      dragRef2.current = { ...dragRef2.current, endH: s2 }
      setLocalDrag({ ...dragRef2.current })
    }
    const onUp = (upEv) => {
      if (dragRef2.current) {
        const { dateKey:dk3, startH, endH } = dragRef2.current
        const s=Math.min(startH,endH), en=Math.max(startH,endH)
        // +2 so ghost and saved time are consistent (match the ghost display of dE+1)
        const endSlotVal = Math.min(endSlot, en + 2)
        setEditingEvent({ event:{ date:dk3, allDay:false, startTime:slotToTime(s), endTime:slotToTime(endSlotVal) }, isNew:true, anchor:{x:upEv.clientX,y:upEv.clientY} })
      }
      dragRef2.current = null; setLocalDrag(null)
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerup', onUp)
    }
    document.addEventListener('pointermove', onMove)
    document.addEventListener('pointerup', onUp)
  }

  // Start a move (drag the event body) or resize (drag its bottom-edge
  // handle) on an existing timed event. `mode` distinguishes the two;
  // both track delta in 15-min slot units and snap the same way
  // drag-to-create does. Persists once on pointer-up — purely visual
  // (via eventDrag) while the drag is in progress.
  const onEventDragStart = (e, ev, mode) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const [sh,sm] = (ev.startTime||'0:00').split(':').map(Number)
    const [eh,em] = (ev.endTime||ev.startTime||'1:00').split(':').map(Number)
    const evStartSlot = sh*4 + Math.round(sm/15)
    const evEndSlot   = eh*4 + Math.round(em/15)
    const startY = e.clientY
    // Option/Alt held at drag-start (mode:'move' only — resize never
    // duplicates) means "duplicate, don't move": the original event stays
    // put and a copy is created at the dragged-to time on drop. Read once
    // at drag-start, same convention as Finder/Google Calendar (the
    // modifier's state when the drag begins is what decides the gesture).
    const duplicate = mode === 'move' && e.altKey
    // Cross-day drag (item 7) — moveRef tracks the pointer's current day
    // column (via elementFromPoint against each column's data-col-datekey,
    // same technique MonthGrid uses for its own drag-over cell detection)
    // alongside the vertical slot delta, resize-only drags never change
    // day (only endTime moves, so there's no "which day" question there).
    moveRef.current = { id: ev.id, dateKey: ev.date, mode, evStartSlot, evEndSlot, startY, deltaSlots: 0, duplicate, srcEvent: ev, curDateKey: ev.date }
    setEventDrag({ ...moveRef.current })
    const onMove = (mv) => {
      if (!moveRef.current) return
      const deltaPx = mv.clientY - moveRef.current.startY
      const deltaSlots = Math.round(deltaPx / PX_PER_SLOT)
      let curDateKey = moveRef.current.dateKey
      if (moveRef.current.mode === 'move') {
        const under = document.elementFromPoint(mv.clientX, mv.clientY)?.closest('[data-col-datekey]')
        if (under) curDateKey = under.getAttribute('data-col-datekey')
      }
      moveRef.current = { ...moveRef.current, deltaSlots, curDateKey }
      setEventDrag({ ...moveRef.current })
    }
    const onUp = async () => {
      const d = moveRef.current
      moveRef.current = null; setEventDrag(null)
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerup', onUp)
      const dateChanged = d && d.curDateKey !== d.dateKey
      if (!d || (d.deltaSlots === 0 && !dateChanged)) return
      let newStart = d.evStartSlot, newEnd = d.evEndSlot
      if (d.mode === 'move') {
        const span = d.evEndSlot - d.evStartSlot
        newStart = Math.max(startSlot, Math.min(endSlot - span, d.evStartSlot + d.deltaSlots))
        newEnd = newStart + span
      } else { // resize — only endTime moves, clamped to stay after start
        newEnd = Math.max(d.evStartSlot + 1, Math.min(endSlot + 1, d.evEndSlot + d.deltaSlots))
      }
      const current = useAppStore.getState().calendarEvents
      if (d.duplicate) {
        const { id: _id, createdAt: _c, source: _s, ...rest } = d.srcEvent
        await persist([...current, { ...rest, id: makeEvtId(), createdAt: Date.now(), source: 'app',
          date: d.curDateKey, startTime: slotToTime(newStart), endTime: slotToTime(newEnd) }])
      } else {
        await persist(current.map(e => e.id === d.id
          ? { ...e, date: d.curDateKey, startTime: slotToTime(newStart), endTime: slotToTime(newEnd) }
          : e))
      }
    }
    document.addEventListener('pointermove', onMove)
    document.addEventListener('pointerup', onUp)
  }

  return (
    <div ref={gridRef} style={{...(fh?{flex:1,minHeight:0,overflowY:isConsistent?'auto':'hidden'}:{maxHeight:440,overflowY:'auto'}),position:'relative',userSelect:'none'}}>
      <div style={{display:'grid',gridTemplateColumns:`${calendarTimeFormat==='24h'?44:58}px repeat(${days.length},1fr)`}}>
        {/* Time label column */}
        <div>
          <div style={{height:28}}/>
          {/* Reserve the same height as the all-day strip below, whether or
              not THIS view has any all-day events — otherwise a day column
              that happens to have one grows taller than its siblings (and
              the label column), pushing its hour rows out of alignment
              with every other column's hour rows and the fixed labels.
              Fixed height, not conditional, is what keeps every column's
              hour-grid starting at the same Y. */}
          {anyAllDayRow && <div style={{height:ALLDAY_ROW_H}}/>}
          {HOURS.map(h=>(
            <div key={h} style={{height:slotH,position:'relative'}}>
              {/* Label straddles the hour's top gridline (its vertical
                  center sits ON the line, via translateY(-50%)) — the
                  Apple/Google Calendar convention, and more robust than a
                  fixed paddingTop: it stays correctly anchored to the line
                  regardless of slotH or font metrics, instead of reading as
                  "belongs to the row below" the way a top-padded label can. */}
              <span style={{position:'absolute',top:0,right:6,transform:'translateY(-50%)',
                fontSize:10,color:'var(--textDim)',fontVariantNumeric:'tabular-nums',whiteSpace:'nowrap',
                background:'var(--surface)',paddingLeft:3,lineHeight:1}}>
                {formatHourLabel(h, calendarTimeFormat)}
              </span>
            </div>
          ))}
        </div>
        {/* Day columns */}
        {days.map(({ dateKey, label, isToday }) => {
          // Exclude the event currently open in the popover from the normal
          // render — its live preview block (below) stands in for it so the
          // grid never has a gap between "drag released" and "Save clicked".
          const editingId = editingEvent?.event?.id
          const timedEvts = allEventsForDate(dateKey).filter(e => !e.allDay && e.startTime && e.id!==editingId)
          const allDayEvts = allEventsForDate(dateKey).filter(e => (e.allDay || !e.startTime) && e.id!==editingId)
          const isDrag = localDrag?.dateKey === dateKey
          const dS = isDrag ? Math.min(localDrag.startH, localDrag.endH) : 0
          const dE = isDrag ? Math.max(localDrag.startH, localDrag.endH)+1 : 0
          // Live preview: the popover is open, editing this date, has a real
          // time range, and isn't in the middle of an active drag (the drag
          // ghost above already covers that moment).
          const showLivePreview = !isDrag && liveForm && liveForm.date===dateKey && !liveForm.allDay && liveForm.startTime
          return (
            <div key={dateKey} data-col-datekey={dateKey} style={{borderLeft:'1px solid var(--borderSubtle)',position:'relative'}}>
              {/* Day header — click to go to day view */}
              <div onClick={()=>{ setViewMode('day'); setViewDate(new Date(dateKey+'T00:00:00')) }}
                style={{height:28,display:'flex',alignItems:'center',justifyContent:'center',fontSize:11,fontWeight:700,
                color:isToday?'var(--accent)':'var(--textDim)',borderBottom:'1px solid var(--borderSubtle)',
                position:'sticky',top:0,background:'var(--surface)',zIndex:5,cursor:'pointer',
                transition:'background 0.1s'}}
                onMouseEnter={e=>e.currentTarget.style.background='var(--surfaceAlt)'}
                onMouseLeave={e=>e.currentTarget.style.background='var(--surface)'}>
                {label}
              </div>
              {/* All-day strip — occupies the same fixed height in every
                  column once ANY day in view has an all-day event, so a
                  column without one still reserves the space rather than
                  letting its hour-grid start higher than its siblings'. */}
              {anyAllDayRow && (
                <div style={{padding:'2px 3px',borderBottom:'1px solid var(--borderSubtle)',height:ALLDAY_ROW_H,overflow:'hidden',boxSizing:'border-box'}}>
                  {liveForm && liveForm.date===dateKey && liveForm.allDay && (
                    <div style={{fontSize:10,padding:'1px 5px',borderRadius:3,marginBottom:1,
                      ...eventChip(liveForm.color||'var(--accent)'),fontWeight:600,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',
                      boxShadow:'0 0 0 2px var(--surface), 0 0 0 3px var(--accent)'}}>
                      {liveForm.title||'New event'}
                    </div>
                  )}
                  {allDayEvts.slice(0,2).map(ev=>(
                    <div key={ev.id} onClick={e=>!ev.readOnly&&ev.source!=='notebook'&&setEditingEvent({event:ev,isNew:false,anchor:{x:e.clientX,y:e.clientY}})}
                      style={{fontSize:10,padding:'1px 5px',borderRadius:3,marginBottom:1,...eventChip(ev.color||'var(--accent)'),fontWeight:600,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',cursor:'pointer'}}>
                      {ev.title}
                    </div>
                  ))}
                  {allDayEvts.length>2&&<div style={{fontSize:9,color:'var(--textDim)'}}>+{allDayEvts.length-2}</div>}
                </div>
              )}
              {/* Hour slots — 52px/hr, 15-min grid lines at 13px */}
              <div style={{position:'relative'}} onPointerDown={e=>onPointerDown(e,dateKey)}>
                {HOURS.map(h=>(
                  <div key={h} style={{height:slotH,position:'relative',borderBottom:'1px solid color-mix(in srgb,var(--border) 55%,transparent)'}}/>
                ))}
                {/* Drag ghost — solid accent fill while actively dragging out a new event */}
                {isDrag&&(
                  <div style={{position:'absolute',top:(dS-startSlot)*PX_PER_SLOT,height:Math.max(PX_PER_SLOT,(dE-dS+1)*PX_PER_SLOT),left:2,right:2,borderRadius:5,
                    background:'var(--accent)',pointerEvents:'none',zIndex:3}}>
                    <div style={{fontSize:10,color:'var(--onAccent, #fff)',padding:'2px 5px',fontWeight:600,lineHeight:1.3}}>{formatTimeLabel(slotToTime(dS), calendarTimeFormat)} – {formatTimeLabel(slotToTime(Math.min(endSlot,dE+1)), calendarTimeFormat)}</div>
                  </div>
                )}
                {/* Cross-day move ghost (item 7) — the dragged event's own
                    block stays put visually in its origin column (below);
                    once the pointer crosses into a different day column,
                    this outline shows where it would land if released here. */}
                {eventDrag && eventDrag.mode==='move' && eventDrag.curDateKey===dateKey && eventDrag.curDateKey!==eventDrag.dateKey && (()=>{
                  const span = eventDrag.evEndSlot - eventDrag.evStartSlot
                  const gStart = Math.max(startSlot, Math.min(endSlot-span, eventDrag.evStartSlot + eventDrag.deltaSlots))
                  return (
                    <div style={{position:'absolute',top:(gStart-startSlot)*PX_PER_SLOT,height:Math.max(PX_PER_SLOT,span*PX_PER_SLOT),left:2,right:2,borderRadius:5,
                      border:'2px dashed var(--accent)',background:'color-mix(in srgb, var(--accent) 14%, transparent)',pointerEvents:'none',zIndex:3}}/>
                  )
                })()}
                {/* Live preview — stands in for the event being edited in the
                    open popover (new or existing) so it stays solid and
                    visible for the entire editing session, not just before
                    the popover opens and after it closes. */}
                {showLivePreview&&(()=>{
                  const [sh,sm]=liveForm.startTime.split(':').map(Number)
                  const [eh,em]=(liveForm.endTime||liveForm.startTime).split(':').map(Number)
                  const topPx=(sh-calendarStartHour)*slotH+(sm/60)*slotH
                  const htPx=Math.max(22,(eh+em/60-sh-sm/60)*slotH)
                  const pvColor = liveForm.color||'var(--accent)'
                  const pvText  = liveForm.color?getContrastText(liveForm.color):'#fff'
                  return (
                    <div style={{position:'absolute',top:topPx,left:2,right:2,height:htPx,
                      background:pvColor,borderRadius:5,padding:'3px 5px 3px 6px',overflow:'hidden',zIndex:4,
                      boxShadow:'0 0 0 2px var(--surface), 0 0 0 3px var(--accent)',pointerEvents:'none'}}>
                      <div style={{fontSize:10,fontWeight:600,color:pvText,lineHeight:1.2}}>{liveForm.title||'New event'}</div>
                    </div>
                  )
                })()}
                {/* Timed events */}
                {timedEvts.map(ev=>{
                  const { startTime: hzStart, endTime: hzEnd } = toHomeTzTime(ev)
                  const [sh,sm]=(hzStart||'0:00').split(':').map(Number)
                  const [eh,em]=(hzEnd||hzStart||'1:00').split(':').map(Number)
                  let topPx=(sh-calendarStartHour)*slotH+(sm/60)*slotH
                  let htPx=Math.max(22,(eh+em/60-sh-sm/60)*slotH)
                  // Live-drag offset — this event is mid move/resize on this
                  // pointer, so its rendered position/height reflects the
                  // in-progress delta instead of the persisted time until
                  // pointer-up actually saves it.
                  const isBeingDragged = eventDrag?.id === ev.id
                  if (isBeingDragged) {
                    if (eventDrag.mode === 'move') {
                      topPx += eventDrag.deltaSlots * PX_PER_SLOT
                    } else {
                      htPx = Math.max(PX_PER_SLOT, htPx + eventDrag.deltaSlots * PX_PER_SLOT)
                    }
                  }
                  // Cross-timezone events opt out of drag-to-reschedule/resize
                  // for now — the drag math (onEventDragStart) operates on the
                  // event's OWN stored timezone slots, but its rendered
                  // position here is home-tz-converted; dragging one would
                  // compute deltas against a position that doesn't match what's
                  // on screen. Simplest correct boundary until that's unified.
                  const draggable = !ev.readOnly && ev.source!=='notebook' && (!ev.timezone || ev.timezone===homeTz)
                  const openMapsEv = (e) => {
                    e.stopPropagation()
                    const q = encodeURIComponent(ev.location)
                    import('@tauri-apps/api/core').then(({invoke})=>invoke('plugin:shell|open',{path:`maps://?daddr=${q}`})).catch(()=>{})
                  }
                  const openMeetingEv = (e) => {
                    e.stopPropagation()
                    import('@tauri-apps/api/core').then(({invoke})=>invoke('plugin:shell|open',{path:ev.meetingUrl})).catch(()=>{})
                  }
                  const evColor = ev.color||'var(--accent)'
                  const evText  = ev.color ? getContrastText(ev.color) : 'var(--bg)'
                  return (
                    <div key={ev.id}
                      onPointerDown={e=>{ e.stopPropagation(); if (draggable) onEventDragStart(e, ev, 'move') }}
                      onClick={e=>{e.stopPropagation();if(!isBeingDragged&&draggable)setEditingEvent({event:ev,isNew:false,anchor:{x:e.clientX,y:e.clientY}})}}
                      style={{position:'absolute',top:topPx,left:2,right:2,height:htPx,
                        background:evColor,
                        borderRadius:5,padding:'3px 5px 3px 6px',cursor:draggable?'grab':'pointer',overflow:'hidden',zIndex:isBeingDragged?6:2,
                        boxShadow:isBeingDragged?'0 4px 14px rgba(0,0,0,0.3)':'none',
                        // Faded further once the pointer has crossed into a
                        // different day column — this block's own column is
                        // no longer where it would land if released now.
                        opacity:isBeingDragged?(eventDrag.curDateKey!==eventDrag.dateKey?0.4:0.92):1}}>
                      <div style={{fontSize:10,fontWeight:600,color:evText,lineHeight:1.2,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{ev.title}</div>
                      {/* Time range — the single most load-bearing piece of
                          info on a week/day block (Apple/Google convention),
                          previously missing entirely. Skipped only when the
                          block's too short to fit a second line without
                          crowding the title. */}
                      {htPx > 30 && <div style={{fontSize:9,color:evText,opacity:0.85,lineHeight:1.2,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{formatTimeLabel(hzStart, calendarTimeFormat)}{hzEnd&&hzEnd!==hzStart?` – ${formatTimeLabel(hzEnd, calendarTimeFormat)}`:''}</div>}
                      {ev.location&&htPx > 44 &&<div onClick={openMapsEv} style={{fontSize:9,color:evText,opacity:0.85,cursor:'pointer',display:'flex',alignItems:'center',gap:2,textDecoration:'underline',textDecorationColor:'currentColor'}}><MapPin size={9} strokeWidth={2} />{ev.location}</div>}
                      {ev.meetingUrl&&htPx > (ev.location?58:44) &&<div onClick={openMeetingEv} title="Join" style={{fontSize:9,color:evText,opacity:0.85,cursor:'pointer',display:'flex',alignItems:'center',gap:2,textDecoration:'underline',textDecorationColor:'currentColor'}}><Video size={9} strokeWidth={2} />Join</div>}
                      {/* Option-drag duplicate tell — original stays put, a
                          copy lands at the drop time; badge signals that's
                          what's about to happen (Finder/Google-Cal convention). */}
                      {isBeingDragged && eventDrag.duplicate && (
                        <div style={{position:'absolute',top:3,right:3,width:14,height:14,borderRadius:'50%',
                          background:'var(--bg)',color:evColor,display:'flex',alignItems:'center',justifyContent:'center',
                          fontSize:11,fontWeight:800,lineHeight:1,boxShadow:'0 1px 3px rgba(0,0,0,0.3)'}}>+</div>
                      )}
                      {/* Resize handle — bottom-edge grab area, only adjusts endTime */}
                      {draggable && htPx > 16 && (
                        <div onPointerDown={e=>onEventDragStart(e, ev, 'resize')}
                          style={{position:'absolute',left:0,right:0,bottom:0,height:6,cursor:'ns-resize'}}/>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ── FullCalendar ──────────────────────────────────────────────────────────────
export function FullCalendar({ notebookEvents = {}, fullHeight = false }) {
  const today    = new Date()
  const todayKey = today.toISOString().slice(0,10)
  const events              = useAppStore(s => s.calendarEvents)
  const setCalendarEventsStore = useAppStore(s => s.setCalendarEventsStore)
  const calendars           = useAppStore(s => s.calendars)
  const addCalendar         = useAppStore(s => s.addCalendar)
  const updateCalendar      = useAppStore(s => s.updateCalendar)
  const removeCalendar      = useAppStore(s => s.removeCalendar)
  const toggleCalendarVisible = useAppStore(s => s.toggleCalendarVisible)
  const calendarStartHour   = useAppStore(s => s.calendarStartHour ?? 0)
  const calendarEndHour     = useAppStore(s => s.calendarEndHour ?? 24)
  const calendarTimeFormat  = useAppStore(s => s.calendarTimeFormat ?? '12h')
  const calendarHourSpacing = useAppStore(s => s.calendarHourSpacing ?? 'consistent')
  // Stable per-mount — the "home" timezone every event's stored time is
  // converted to for display/positioning when it differs from the event's
  // own timezone (5.7). Recomputing on every render would be wasteful and
  // pointless (the system tz doesn't change mid-session).
  const homeTz = useRef(getHomeTimezone()).current
  // Resolves an event's stored start/end time into home-tz-adjusted values
  // for display and grid positioning. Display-only, scoped deliberately:
  // the event stays bucketed under its stored `date` (the day-column /
  // recurrence matching never re-derives from the converted time), so a
  // conversion that would cross a day boundary just shows a time near the
  // top/bottom edge of that column rather than actually moving columns —
  // simplest correct-enough behavior without touching recurrence math.
  // No-op passthrough for events with no timezone field (legacy/pre-5.7)
  // or one already matching home.
  const toHomeTzTime = (ev) => {
    if (!ev.timezone || ev.timezone === homeTz || !ev.startTime) return { startTime: ev.startTime, endTime: ev.endTime }
    const s = convertWallTime(ev.date, ev.startTime, ev.timezone, homeTz)
    const e = ev.endTime ? convertWallTime(ev.date, ev.endTime, ev.timezone, homeTz) : null
    return { startTime: s.time, endTime: e ? e.time : null }
  }
  const defaultEventDuration = useAppStore(s => s.defaultEventDuration ?? 60)
  const defaultReminderMinutes = useAppStore(s => s.defaultReminderMinutes ?? null)
  const calendarWeekStart   = useAppStore(s => s.calendarWeekStart ?? 0)
  const [viewMode,     setViewMode]     = useState('month')
  const [viewDate,     setViewDate]     = useState(new Date())
  const [editingEvent, setEditingEvent] = useState(null) // {event, isNew}
  // Live form snapshot from the open EventModal — lets the grid keep showing
  // a solid preview block for an unsaved new/edited event instead of it
  // vanishing between drag-release and Save (see EventModal's onLiveChange).
  const [liveForm, setLiveForm] = useState(null)
  const [showMonthPicker, setShowMonthPicker] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchAnchor, setSearchAnchor] = useState(null) // {x,y} of the titlebar search button
  const [searchQ,    setSearchQ]    = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [icsImporting,    setIcsImporting]    = useState(false)
  const [icsResult,       setIcsResult]       = useState(null) // { added, skipped }
  const [sysEvents,       setSysEvents]       = useState([])   // macOS EventKit, read-only
  const icsInputRef = useRef(null)

  const persist = async (evts) => { setCalendarEventsStore(evts); await saveCalendarEvents(evts) }

  // ── System calendar (macOS EventKit) — read-only overlay ────────────────────
  // Fetches events around the visible month; merged into the day lookups below.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core')
        const anchor = new Date(viewDate.getFullYear(), viewDate.getMonth(), 1)
        const start = new Date(anchor.getFullYear(), anchor.getMonth() - 1, 1).getTime() / 1000
        const end   = new Date(anchor.getFullYear(), anchor.getMonth() + 2, 0).getTime() / 1000
        const raw = await invoke('eventkit_fetch', { start, end })
        if (cancelled || !Array.isArray(raw)) return
        // Group by the macOS calendar's real name (e.calendar, already
        // extracted server-side by eventkit.rs) instead of collapsing every
        // system event into one gray bucket. Any name not yet in the store's
        // `calendars` list gets auto-registered (deterministic hash color,
        // visible by default) so it shows up in the visibility toggle.
        const currentCalendars = useAppStore.getState().calendars
        const seenNames = new Set(currentCalendars.map(c => c.name))
        for (const e of raw) {
          const name = e.calendar || 'Other'
          const id = `sys_${name}`
          if (!seenNames.has(name) && !currentCalendars.some(c => c.id === id)) {
            seenNames.add(name)
            addCalendar({ id, name, color: hashToColor(name), visible: true, system: true })
          }
        }
        setSysEvents(raw.map(e => {
          const sd = new Date(e.start * 1000)
          const name = e.calendar || 'Other'
          return {
            id: `sys_${e.id}`,
            title: e.title || 'Untitled',
            date: dkey(sd.getFullYear(), sd.getMonth(), sd.getDate()),
            startTime: e.all_day ? null : `${fmt2(sd.getHours())}:${fmt2(sd.getMinutes())}`,
            endTime: e.all_day ? null : (() => { const ed = new Date(e.end * 1000); return `${fmt2(ed.getHours())}:${fmt2(ed.getMinutes())}` })(),
            allDay: e.all_day,
            location: e.location || '',
            color: hashToColor(name),
            calendarId: `sys_${name}`,
            source: 'system',
            readOnly: true,
          }
        }))
      } catch { /* non-macOS, denied, or not in Tauri — silently no system events */ }
    })()
    return () => { cancelled = true }
  }, [viewDate])

  // Import / Export / Search live in the global titlebar (App.jsx), not the
  // calendar card itself — same window, so a plain DOM CustomEvent bridges
  // them to this component (unlike the cross-webview Settings→Holidays case
  // just below, which needs a real Tauri event instead).
  useEffect(() => {
    const onImport = () => icsInputRef.current?.click()
    const onExport = () => handleExportIcs()
    const onSearchToggle = (e) => {
      setSearchOpen(v => {
        const next = !v
        if (next) setSearchAnchor(e.detail || null)
        else setSearchQ('')
        return next
      })
    }
    window.addEventListener('gnos:calendar-import', onImport)
    window.addEventListener('gnos:calendar-export', onExport)
    window.addEventListener('gnos:calendar-search-toggle', onSearchToggle)
    return () => {
      window.removeEventListener('gnos:calendar-import', onImport)
      window.removeEventListener('gnos:calendar-export', onExport)
      window.removeEventListener('gnos:calendar-search-toggle', onSearchToggle)
    }
  }, [])

  // Settings window's "Import Holidays…" button lives in a separate Tauri
  // webview — a plain DOM event can't cross windows, so it emits a real
  // Tauri event carrying the chosen country code instead.
  useEffect(() => {
    let unlisten
    ;(async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event')
        unlisten = await listen('gnos:import-holidays', (e) => { handleImportHolidays(e.payload) })
      } catch { /* non-Tauri env */ }
    })()
    return () => unlisten?.()
  }, [events])

  // ── .ics import ──────────────────────────────────────────────────────────────
  function parseIcs(text) {
    const evts = []
    const blocks = text.split(/BEGIN:VEVENT/i).slice(1)
    for (const block of blocks) {
      try {
        const end = block.indexOf('END:VEVENT')
        const body = end > -1 ? block.slice(0, end) : block
        const get = key => {
          // Handle folded lines (RFC 5545: continuation lines start with space/tab)
          const unfolded = body.replace(/\r?\n[ \t]/g, '')
          const m = unfolded.match(new RegExp(`^${key}(?:;[^:]*)?:(.*)$`, 'mi'))
          return m ? m[1].trim() : null
        }
        const summary = get('SUMMARY')?.replace(/\\,/g,',').replace(/\\n/g,' ').replace(/\\;/g,';') || 'Untitled'
        const dtstart = get('DTSTART') || ''
        const dtend   = get('DTEND') || ''
        // Timezone (5.7) — DTSTART's TZID param, if present. A bare DTSTART
        // with a trailing Z is UTC; no TZID and no Z is floating/local time
        // (left as null — same as every pre-5.7 imported event).
        const unfoldedForTz = body.replace(/\r?\n[ \t]/g, '')
        const tzidMatch = unfoldedForTz.match(/^DTSTART;[^:]*TZID=([^;:]+)/mi)
        const timezone = tzidMatch ? tzidMatch[1] : (dtstart.endsWith('Z') ? 'UTC' : null)
        // Attendees (5.3, descriptive-only) — one ATTENDEE line per guest;
        // prefer the CN= display name, fall back to the mailto: address.
        const unfoldedBody = body.replace(/\r?\n[ \t]/g, '')
        const attendees = [...unfoldedBody.matchAll(/^ATTENDEE(?:;[^:]*)?:(.*)$/gim)].map(m => {
          const line = m[0]
          const cn = line.match(/CN=([^;:]+)/i)
          if (cn) return cn[1].trim()
          const mail = m[1].replace(/^mailto:/i, '').trim()
          return mail
        }).filter(Boolean)
        // Meeting link (item 2) — mirrors ATTENDEE/timezone's round-trip pattern.
        const meetingUrl = get('URL') || ''

        // Parse DTSTART — DATE (YYYYMMDD) or DATETIME (YYYYMMDDTHHmmssZ)
        const parseIcsDate = (s) => {
          if (!s) return null
          const d = s.replace(/[TZ]/g,'')
          if (d.length >= 8) {
            const y=d.slice(0,4), mo=d.slice(4,6), day=d.slice(6,8)
            const h=d.slice(8,10)||'00', min=d.slice(10,12)||'00'
            return { dateKey:`${y}-${mo}-${day}`, time:`${h}:${min}`, isAllDay: s.length===8 }
          }
          return null
        }
        const start = parseIcsDate(dtstart)
        if (!start) continue

        const startObj = parseIcsDate(dtend)
        const color = EVENT_COLORS[0]
        evts.push({
          id: makeEvtId(),
          title: summary,
          date: start.dateKey,
          startTime: start.isAllDay ? null : start.time,
          endTime: startObj && !startObj.isAllDay ? startObj.time : null,
          allDay: start.isAllDay,
          color,
          attendees,
          meetingUrl,
          timezone: start.isAllDay ? null : timezone,
          source: 'ics',
          createdAt: new Date().toISOString(),
        })
      } catch { /* skip malformed blocks */ }
    }
    return evts
  }

  const handleIcsFile = async (file) => {
    if (!file) return
    setIcsImporting(true)
    setIcsResult(null)
    try {
      const text = await file.text()
      const parsed = parseIcs(text)
      if (!parsed.length) { setIcsResult({ added: 0, skipped: 0 }); setIcsImporting(false); return }
      // Deduplicate against existing events by title + date
      const existing = new Set(events.map(e => `${e.title}|${e.date}`))
      const fresh = parsed.filter(e => !existing.has(`${e.title}|${e.date}`))
      const skipped = parsed.length - fresh.length
      if (fresh.length) await persist([...events, ...fresh])
      setIcsResult({ added: fresh.length, skipped })
      setTimeout(() => setIcsResult(null), 4000)
    } catch (err) {
      console.warn('[Gnos] .ics import failed:', err)
      setIcsResult({ error: true })
      setTimeout(() => setIcsResult(null), 3000)
    }
    setIcsImporting(false)
  }

  // ── Holidays import (5.11) — manual, one-shot, no background fetch/refresh.
  // One explicit user action (clicking "Import Holidays…" in Settings) fires
  // one fetch against Nager.Date's public .ics endpoint (MIT-licensed, no
  // API key, no account) and imports the result exactly like a manually
  // picked .ics file — no stored subscription, no re-fetch on next launch.
  // Triggered cross-window via Tauri's emit/listen (Settings is a separate
  // webview window, so a plain DOM CustomEvent like gnos:import-ics can't
  // reach this window) — see the listen('gnos:import-holidays', …) effect.
  const handleImportHolidays = async (countryCode) => {
    setIcsImporting(true)
    setIcsResult(null)
    try {
      const url = `https://date.nager.at/Ics/Calendar?countryCodes=${encodeURIComponent(countryCode)}&addObservedEvent=true&languageCode=en`
      const res = await fetch(url)
      if (!res.ok) throw new Error(`Nager.Date returned ${res.status}`)
      const text = await res.text()
      const parsed = parseIcs(text).map(e => ({ ...e, source: 'holidays', color: '#6B7280' }))
      if (!parsed.length) { setIcsResult({ added: 0, skipped: 0 }); setIcsImporting(false); return }
      const existing = new Set(events.map(e => `${e.title}|${e.date}`))
      const fresh = parsed.filter(e => !existing.has(`${e.title}|${e.date}`))
      const skipped = parsed.length - fresh.length
      if (fresh.length) await persist([...events, ...fresh])
      setIcsResult({ added: fresh.length, skipped })
      setTimeout(() => setIcsResult(null), 4000)
    } catch (err) {
      console.warn('[Gnos] Holidays import failed:', err)
      setIcsResult({ error: true })
      setTimeout(() => setIcsResult(null), 3000)
    }
    setIcsImporting(false)
  }

  // ── .ics export ──────────────────────────────────────────────────────────────
  // Serializes the app's own events (not read-only system/notebook overlays,
  // and not the events this app itself just imported — re-exporting those
  // back out would round-trip someone else's calendar under Gnos's name) to
  // a standard iCalendar file. Fully local — a file save, zero network.
  function escapeIcsText(s) {
    return String(s ?? '').replace(/\\/g,'\\\\').replace(/;/g,'\\;').replace(/,/g,'\\,').replace(/\n/g,'\\n')
  }
  function eventToIcs(ev) {
    const dt = ev.date.replace(/-/g,'')
    const lines = [
      'BEGIN:VEVENT',
      `UID:${ev.id}@gnos`,
      `DTSTAMP:${new Date().toISOString().replace(/[-:]/g,'').split('.')[0]}Z`,
      `SUMMARY:${escapeIcsText(ev.title)}`,
    ]
    // IANA TZID param (5.7) — omitted (floating/local time) when the event
    // has no explicit timezone, matching the pre-5.7 export shape exactly
    // for events that predate this field.
    const tzParam = (!ev.allDay && ev.timezone) ? `;TZID=${ev.timezone}` : ''
    if (ev.allDay || !ev.startTime) {
      lines.push(`DTSTART;VALUE=DATE:${dt}`)
    } else {
      const [sh,sm] = ev.startTime.split(':')
      lines.push(`DTSTART${tzParam}:${dt}T${fmt2(sh)}${fmt2(sm)}00`)
      if (ev.endTime) {
        const [eh,em] = ev.endTime.split(':')
        lines.push(`DTEND${tzParam}:${dt}T${fmt2(eh)}${fmt2(em)}00`)
      }
    }
    if (ev.location) lines.push(`LOCATION:${escapeIcsText(ev.location)}`)
    if (ev.meetingUrl) lines.push(`URL:${ev.meetingUrl}`)
    if (ev.description) lines.push(`DESCRIPTION:${escapeIcsText(ev.description)}`)
    // Descriptive-only (5.3) — no RSVP tracking, just who was invited.
    // Each attendee round-trips as a standard ATTENDEE line so external
    // calendar apps see the guest list even though Gnos doesn't manage
    // responses. Non-email strings still get a syntactically valid mailto:
    // (most calendar apps tolerate this — CN carries the real display text).
    const isEmail = s => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)
    for (const a of (ev.attendees || [])) {
      const mailto = isEmail(a) ? a : `${encodeURIComponent(a).replace(/%20/g,'.')}@unknown.invalid`
      lines.push(`ATTENDEE;CN=${escapeIcsText(a)}:mailto:${mailto}`)
    }
    if (ev.recurrence && ev.recurrence !== 'none') {
      const freqMap = { daily:'DAILY', weekly:'WEEKLY', monthly:'MONTHLY', yearly:'YEARLY',
        custom: { day:'DAILY', week:'WEEKLY', month:'MONTHLY', year:'YEARLY' }[ev.customUnit||'week'] }
      const freq = ev.recurrence === 'custom' ? freqMap.custom : freqMap[ev.recurrence]
      let rrule = `FREQ=${freq}`
      if (ev.recurrence === 'custom' && ev.customInterval > 1) rrule += `;INTERVAL=${ev.customInterval}`
      if (ev.recurrence === 'custom' && ev.customUnit === 'week' && ev.customDays?.length) {
        const dayCodes = ['SU','MO','TU','WE','TH','FR','SA']
        rrule += `;BYDAY=${ev.customDays.map(d=>dayCodes[d]).join(',')}`
      }
      if (ev.recurrenceEndDate) rrule += `;UNTIL=${ev.recurrenceEndDate.replace(/-/g,'')}`
      lines.push(`RRULE:${rrule}`)
    }
    if (ev.reminderMinutes != null) {
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escapeIcsText(ev.title)}`,
        `TRIGGER:-PT${ev.reminderMinutes}M`, 'END:VALARM')
    }
    lines.push('END:VEVENT')
    return lines.join('\r\n')
  }
  const [icsExporting, setIcsExporting] = useState(false)
  // Broadcasts busy state to the titlebar's Import/Export buttons (App.jsx)
  // — those buttons live outside this component now, so they can't read
  // icsImporting/icsExporting directly the way an in-card button could.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('gnos:calendar-ics-busy', { detail: { importing: icsImporting, exporting: icsExporting } }))
  }, [icsImporting, icsExporting])
  const handleExportIcs = async () => {
    setIcsExporting(true)
    try {
      const exportable = events.filter(e => e.source !== 'ics')
      const body = [
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Gnos//Calendar//EN', 'CALSCALE:GREGORIAN',
        ...exportable.map(eventToIcs),
        'END:VCALENDAR',
      ].join('\r\n')
      const fileName = `gnos-calendar-${new Date().toISOString().slice(0,10)}.ics`
      if (typeof window.__TAURI_INTERNALS__ !== 'undefined') {
        const { save } = await import('@tauri-apps/plugin-dialog')
        const path = await save({ defaultPath: fileName, filters: [{ name: 'iCalendar', extensions: ['ics'] }] })
        if (path) {
          const { writeTextFile } = await import('@tauri-apps/plugin-fs')
          await writeTextFile(path, body)
        }
      } else {
        const blob = new Blob([body], { type: 'text/calendar' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url; a.download = fileName; a.click()
        URL.revokeObjectURL(url)
      }
    } catch (err) {
      console.warn('[Gnos] .ics export failed:', err)
    }
    setIcsExporting(false)
  }

  // A calendar not yet in the store (shouldn't normally happen — 'default'
  // is seeded on boot, system calendars self-register on fetch) is treated
  // as visible so an event never silently vanishes because of a missing
  // lookup entry.
  const isCalendarVisible = (calendarId) => {
    const cal = calendars.find(c => c.id === (calendarId || 'default'))
    return cal ? cal.visible !== false : true
  }
  const allEventsForDate = (dateKey) => {
    const appEvts = eventsForDateKey(dateKey, events).filter(e => isCalendarVisible(e.calendarId))
    const nbEvts  = (notebookEvents[dateKey] || []).map((t,i) => ({
      id:`nb_${dateKey}_${i}`, title: typeof t==='string'?t:String(t),
      date:dateKey, color:'#6B7280', source:'notebook', allDay:true,
    }))
    const sysEvts = sysEvents.filter(e => e.date === dateKey && isCalendarVisible(e.calendarId))
    return [...appEvts, ...nbEvts, ...sysEvts]
  }

  // ── Event search — filters the flat `events` array by title/location/
  // description substring match. Notebook and read-only system events are
  // excluded: neither can be opened in EventModal (see the click guards
  // elsewhere in this file), so a search result the user can't act on would
  // just be a dead end.
  const searchResults = (() => {
    const q = searchQ.trim().toLowerCase()
    if (!q) return []
    return events
      .filter(e => e.title?.toLowerCase().includes(q) || e.location?.toLowerCase().includes(q) || e.description?.toLowerCase().includes(q))
      .sort((a,b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0)
      .slice(0, 20)
      // Display-only home-tz conversion (5.7) — startTime here feeds only
      // the popover's label text, never the actual event or jumpToEvent's
      // navigation, so the stored value elsewhere stays untouched.
      .map(e => ({ ...e, startTime: toHomeTzTime(e).startTime }))
  })()
  const jumpToEvent = (searchResultEv) => {
    // searchResults' copies carry a home-tz-converted startTime for display
    // only (see the .map above) — re-fetch the real stored event by id so
    // EventModal opens with the actual saved values, not the display copy.
    const ev = events.find(e => e.id === searchResultEv.id) || searchResultEv
    setViewDate(new Date(ev.date + 'T00:00:00'))
    setViewMode(ev.allDay || !ev.startTime ? 'month' : 'day')
    setEditingEvent({ event: ev, isNew: false, anchor: { x: window.innerWidth/2 - 164, y: 120 } })
    setSearchOpen(false)
    setSearchQ('')
  }

  const handleSave = async (form) => {
    const now = new Date().toISOString()
    if (!editingEvent?.event?.id) {
      await persist([...events, {...form, id:makeEvtId(), createdAt:now, source:'app'}])
    } else {
      await persist(events.map(e => e.id===editingEvent.event.id ? {...e,...form} : e))
    }
    setEditingEvent(null)
    setLiveForm(null)
  }
  // Delete — not instant/permanent. Keeps the just-deleted event in memory
  // for a short undo window (toast + Undo button, Gmail/Google-Calendar
  // style) and only actually persists the removal once that window expires
  // without being clicked. Calendar events are flat JSON-array entries (no
  // per-event file), so this in-memory approach stands in for the
  // file-based moveToTrash() other content types get.
  const lastDeletedRef = useRef(null)
  const undoTimerRef = useRef(null)
  const [undoToast, setUndoToast] = useState(null) // { title } while the undo window is open
  const handleDelete = async () => {
    const target = editingEvent?.event
    if (target?.id) {
      lastDeletedRef.current = target
      await persist(useAppStore.getState().calendarEvents.filter(e=>e.id!==target.id))
      setUndoToast({ title: target.title })
      clearTimeout(undoTimerRef.current)
      undoTimerRef.current = setTimeout(() => { lastDeletedRef.current = null; setUndoToast(null) }, 6000)
    }
    setEditingEvent(null)
    setLiveForm(null)
  }
  const undoDelete = async () => {
    clearTimeout(undoTimerRef.current)
    const restored = lastDeletedRef.current
    if (restored) await persist([...useAppStore.getState().calendarEvents, restored])
    lastDeletedRef.current = null
    setUndoToast(null)
  }

  // ── Reminders (5.1) — in-app toast only, v1. Fires while this calendar
  // instance is mounted (the Calendar tab/planner-tab is open) and the app
  // is focused; it is NOT a background OS-level notification, so a
  // reminder for an event that comes due while Gnos isn't open or this view
  // isn't mounted will be missed. That's a real, documented limitation of
  // this v1 — native notifications (tauri-plugin-notification + a
  // scheduler that survives minimizing) are the follow-up, not built here.
  // Checked once a minute; `firedReminders` dedupes so the same event+date
  // doesn't retoast on every tick once it's already fired.
  const [reminderToast, setReminderToast] = useState(null) // { title } while shown
  const firedRemindersRef = useRef(new Set())
  useEffect(() => {
    const check = () => {
      const now = new Date()
      for (const ev of events) {
        if (ev.reminderMinutes == null || !ev.date) continue
        const key = `${ev.id}|${ev.date}`
        if (firedRemindersRef.current.has(key)) continue
        const [h, m] = (ev.startTime || '00:00').split(':').map(Number)
        const eventAt = new Date(ev.date + 'T00:00:00')
        eventAt.setHours(h || 0, m || 0, 0, 0)
        const fireAt = new Date(eventAt.getTime() - ev.reminderMinutes * 60000)
        if (now >= fireAt && now < eventAt) {
          firedRemindersRef.current.add(key)
          setReminderToast({ title: ev.title })
          setTimeout(() => setReminderToast(null), 6000)
        }
      }
    }
    check()
    const id = setInterval(check, 60000)
    return () => clearInterval(id)
  }, [events])

  const step = (dir) => {
    const d = new Date(viewDate)
    if (viewMode === 'week') d.setDate(d.getDate() + 7 * dir)
    else if (viewMode === 'day') d.setDate(d.getDate() + dir)
    else {
      // Move from the 1st, then put the day back: Jan 31 plus a month would
      // otherwise roll over into March and skip February.
      const day = d.getDate()
      d.setDate(1)
      d.setMonth(d.getMonth() + (viewMode === 'year' ? 12 : 1) * dir)
      d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()))
    }
    setViewDate(d)
  }
  const prev = () => step(-1)
  const next = () => step(1)

  // ── Keyboard shortcuts — scoped to this mounted calendar instance, only
  // when focus isn't in a text field (so typing in the search box or an
  // event's title doesn't fire calendar navigation). Escape closes whichever
  // overlay is topmost; EventModal handles its own Escape separately when
  // it's open, so this effect skips that key entirely while editing to
  // avoid a double-close.
  // Cmd+C / Cmd+V event copy-paste (6, replaces the footer Duplicate button).
  // Plain ref, not the system clipboard — app-internal, same pattern as
  // lastDeletedRef for undo-delete. Copy only makes sense while looking at
  // an existing (non-new) event, i.e. the modal open; paste should work
  // whether or not the modal happens to be open.
  const copiedEventRef = useRef(null)
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = document.activeElement?.tagName
      const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable
      const mod = e.metaKey || e.ctrlKey
      // Copy needs to reach through the editingEvent guard below (you copy
      // *while* the popover is open) but must not fire while typing in a
      // text field (title/description) where Cmd+C is a normal text-copy.
      if (mod && (e.key === 'c' || e.key === 'C') && editingEvent && !editingEvent.isNew && !isTyping) {
        copiedEventRef.current = editingEvent.event
        return
      }
      // Paste works with or without the modal open (not gated by the
      // editingEvent guard below), but still not while typing.
      if (mod && (e.key === 'v' || e.key === 'V') && copiedEventRef.current && !isTyping) {
        e.preventDefault()
        const { id: _id, createdAt: _c, source: _s, ...rest } = copiedEventRef.current
        setEditingEvent({ event: { ...rest, date: todayKey }, isNew: true, anchor:{x:window.innerWidth/2-164,y:120} })
        return
      }
      if (e.key === 'Escape') {
        if (isTyping || editingEvent) return // EventModal / the field itself handles it
        if (searchOpen) { setSearchOpen(false); setSearchQ(''); return }
        if (showMonthPicker) { setShowMonthPicker(false); return }
        return
      }
      if (isTyping || editingEvent) return
      if (e.key === 'ArrowLeft')  { e.preventDefault(); prev() }
      else if (e.key === 'ArrowRight') { e.preventDefault(); next() }
      else if (e.key === 't' || e.key === 'T') { setViewDate(new Date()) }
      else if (e.key === 'n' || e.key === 'N') {
        setEditingEvent({ event:{date:todayKey}, isNew:true, anchor:{x:window.innerWidth/2-164,y:120} })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editingEvent, searchOpen, showMonthPicker, viewMode, viewDate, todayKey])

  const headerLabel = viewMode==='year'
    ? String(viewDate.getFullYear())
    : viewMode==='month'
    ? viewDate.toLocaleDateString('en-US',{month:'long',year:'numeric'})
    : viewMode==='week'
    ? (()=>{ const sun=new Date(viewDate); sun.setDate(sun.getDate()-sun.getDay()); const sat=new Date(sun); sat.setDate(sat.getDate()+6); return `${sun.toLocaleDateString('en-US',{month:'short',day:'numeric'})} – ${sat.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})}` })()
    : viewDate.toLocaleDateString('en-US',{weekday:'long',month:'long',day:'numeric',year:'numeric'})


  const getWeekDays = () => {
    const start = new Date(viewDate)
    const dayOfWeek = start.getDay()
    const diff = (dayOfWeek - calendarWeekStart + 7) % 7
    start.setDate(start.getDate() - diff)
    return Array.from({length:7},(_,i)=>{ const d=new Date(start); d.setDate(d.getDate()+i); return { dateKey:dkey(d.getFullYear(),d.getMonth(),d.getDate()), label:d.toLocaleDateString('en-US',{weekday:'short',day:'numeric'}), isToday:d.toDateString()===today.toDateString() } })
  }

  const deleteCalendar = (id) => {
    // Events on the deleted calendar move to 'default' rather than
    // vanishing — same "reassign, don't orphan" rule as everywhere else
    // events reference a calendarId.
    removeCalendar(id)
    const current = useAppStore.getState().calendarEvents
    if (current.some(e => e.calendarId === id)) {
      persist(current.map(e => e.calendarId === id ? { ...e, calendarId: 'default' } : e))
    }
  }

  return (
    // fullHeight (the real Calendar page, CalendarView.jsx) already sits
    // inside the app's own floating content-card (App.jsx's
    // .gnos-content-frame) — giving this its own border/radius/background
    // on top of that doubled up as a visible inner border wasting space
    // that no other view has. Only the embedded case (LibraryView's planner
    // tab, where this renders as one box among other page content rather
    // than as the page itself) keeps its own card chrome.
    <div style={{background:fullHeight?'transparent':'var(--surface)',border:fullHeight?'none':'1px solid var(--border)',
      borderRadius:fullHeight?0:10,padding:0,marginBottom:fullHeight?0:8,
      position:'relative',overflow:'hidden',
      ...(fullHeight?{flex:1,display:'flex',flexDirection:'column',minHeight:0}:{display:'flex',flexDirection:'column'})}}>

      {/* Hidden .ics file input */}
      <input ref={icsInputRef} type="file" accept=".ics,text/calendar" style={{display:'none'}}
        onChange={e=>{ const f=e.target.files?.[0]; e.target.value=''; if(f) handleIcsFile(f) }} />

      {/* Toolbar — full width, ABOVE the sidebar/grid split (same as the
          app's own header/sidebar relationship: the header spans edge to
          edge and only the content below it gets pushed over, not the
          header itself). No visual seam between this row and the grid
          below — same background/no divider — only the sidebar toggling
          open pushes the grid, never the toolbar. */}
      <div style={{padding:'12px 12px 0'}}>
      {/* Toolbar — inline when embedded, portaled into the global header when full-page */}
      {(() => {
        const icsToast = icsResult && (
          <div style={{fontSize:11,fontWeight:600,color:icsResult.error?'#f85149':'var(--text)',
            background:icsResult.error?'rgba(248,81,73,0.1)':'var(--surfaceAlt)',
            border:`1px solid ${icsResult.error?'rgba(248,81,73,0.3)':'var(--border)'}`,
            borderRadius:7,padding:'0 10px',height:28,display:'flex',alignItems:'center',gap:5,whiteSpace:'nowrap'}}>
            {icsResult.error
              ? <><AlertTriangle size={11} strokeWidth={2} />Import failed</>
              : icsResult.added === 0
                ? <><Check size={11} strokeWidth={2} />No new events</>
                : <><Check size={11} strokeWidth={2} />{`${icsResult.added} event${icsResult.added!==1?'s':''} imported${icsResult.skipped?` · ${icsResult.skipped} skipped`:''}`}</>}
          </div>
        )
        const navControls = (
        <div style={{display:'flex',alignItems:'center',gap:4}}>
          {/* Always visible, not gated on calendars.length > 1 — this is
              also the only entry point for CREATING a calendar (Work/
              School/etc), so it has to be reachable before any extra
              calendar exists, not just after. */}
          <button onClick={()=>setSidebarOpen(v=>!v)} title="Manage calendars"
            style={{width:28,height:28,borderRadius:7,border:'1px solid var(--border)',
              background:sidebarOpen?'var(--accent)':'var(--surfaceAlt)',color:sidebarOpen?'var(--bg)':'var(--textDim)',
              cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',transition:'background 0.12s,color 0.12s',marginRight:2}}>
            <Layers size={13} strokeWidth={1.8} />
          </button>
          <button onClick={prev} style={{width:28,height:28,borderRadius:7,border:'1px solid var(--border)',background:'var(--surfaceAlt)',color:'var(--text)',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',fontSize:16,lineHeight:1}}>‹</button>
          <button onClick={next} style={{width:28,height:28,borderRadius:7,border:'1px solid var(--border)',background:'var(--surfaceAlt)',color:'var(--text)',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',fontSize:16,lineHeight:1}}>›</button>
          <button onClick={()=>setViewDate(new Date())} style={{height:28,padding:'0 10px',borderRadius:7,border:'1px solid var(--border)',background:'var(--surfaceAlt)',color:'var(--textDim)',fontSize:11,fontWeight:600,cursor:'pointer'}}>Today</button>
          <button onClick={()=>setShowMonthPicker(v=>!v)}
            style={{height:28,padding:'0 10px',borderRadius:7,border:'1px solid var(--border)',background:showMonthPicker?'var(--accent)':'none',color:showMonthPicker?'var(--bg)':'var(--text)',fontSize:13,fontWeight:700,cursor:'pointer',transition:'background 0.12s,color 0.12s',marginLeft:2,display:'flex',alignItems:'center',gap:4}}>
            {headerLabel}
            <ChevronDown size={10} strokeWidth={1.5} style={{opacity:0.6,transition:'transform 0.15s',transform:showMonthPicker?'rotate(180deg)':'none'}} />
          </button>
        </div>
        )
        const actionControls = (
        <div style={{display:'flex',gap:6,alignItems:'center'}}>
          <button onClick={e=>{const r=e.currentTarget.getBoundingClientRect();setEditingEvent({event:{date:todayKey},isNew:true,anchor:{x:r.left,y:r.bottom+6}})}}
            title="New event"
            style={{height:28,padding:'0 12px',borderRadius:7,
              border:'1px solid var(--border)',background:'var(--surfaceAlt)',color:'var(--text)',
              fontSize:11,fontWeight:600,cursor:'pointer',display:'flex',alignItems:'center',gap:5,
              transition:'background 0.12s,border-color 0.12s'}}
            onMouseEnter={e=>{e.currentTarget.style.borderColor='var(--accent)'}}
            onMouseLeave={e=>{e.currentTarget.style.borderColor='var(--border)'}}>
            <Plus size={12} strokeWidth={1.7} color="var(--accent)" />
            Event
          </button>
          <SegmentedControl
            options={[{value:'year',label:'Year'},{value:'month',label:'Month'},{value:'week',label:'Week'},{value:'day',label:'Day'}]}
            value={viewMode} onChange={setViewMode} />
        </div>
        )
        // Import/Export/Search live in the global titlebar (App.jsx) now —
        // Layers, New Event, and the view-switch stay here in the card.
        return (
          <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:10,flexWrap:'wrap',gap:6,flexShrink:0}}>
            {navControls}
            <div style={{display:'flex',alignItems:'center',gap:6,flexWrap:'wrap'}}>
              {icsToast}
              {actionControls}
            </div>
          </div>
        )
      })()}
      {/* Month/year picker dropdown */}
      {showMonthPicker&&(
        <MonthYearPicker
          viewDate={viewDate}
          onSelect={(y,m)=>{ setViewDate(new Date(y,m,1)); setShowMonthPicker(false) }}
          onClose={()=>setShowMonthPicker(false)}
        />
      )}
      {/* Search — triggered from the titlebar's search button (App.jsx), not
          this card; portaled + anchored to that button's screen rect. */}
      {searchOpen && (
        <CalendarSearchPopover
          query={searchQ} onQueryChange={setSearchQ}
          results={searchResults} onPick={jumpToEvent}
          onClose={()=>{setSearchOpen(false);setSearchQ('')}}
          timeFormat={calendarTimeFormat}
          anchor={searchAnchor}
        />
      )}
      </div>
      {/* Sidebar/grid row — sits BELOW the full-width toolbar above, same
          relationship as the app's own header/sidebar: only this row gets
          pushed over when the sidebar opens, the toolbar never moves. */}
      <div style={{...(fullHeight?{flex:1,display:'flex',minHeight:0}:{display:'flex'})}}>
        {/* Push-panel calendar management sidebar (5.4) — sits beside the
            grid and the grid shrinks to make room, rather than floating
            over it. Always rendered (width animates to 0 when closed) so
            the slide transition has something to animate. No visual seam
            (background/border) between this and the grid — same surface,
            only the toggle changes width. */}
        <CalendarSidebar calendars={calendars} open={sidebarOpen}
          onToggle={toggleCalendarVisible} onAdd={addCalendar}
          onRename={(id,name)=>updateCalendar(id,{name})} onRecolor={(id,color)=>updateCalendar(id,{color})}
          onDelete={deleteCalendar} />

        <div style={{flex:1,minWidth:0,padding:'8px 12px 12px',position:'relative',overflow:'hidden',
          ...(fullHeight?{display:'flex',flexDirection:'column',minHeight:0}:{})}}>
      {viewMode==='year'&&<YearGrid viewDate={viewDate} todayKey={todayKey} allEventsForDate={allEventsForDate} setViewMode={setViewMode} setViewDate={setViewDate} fullHeight={fullHeight}/>}
      {viewMode==='month'&&<MonthGrid viewDate={viewDate} todayKey={todayKey} allEventsForDate={allEventsForDate} setViewMode={setViewMode} setViewDate={setViewDate} setEditingEvent={setEditingEvent} fullHeight={fullHeight} calendarTimeFormat={calendarTimeFormat} toHomeTzTime={toHomeTzTime} persist={persist}/>}
      {viewMode==='week'&&<TimeGrid days={getWeekDays()} fullHeight={fullHeight} calendarStartHour={calendarStartHour} calendarEndHour={calendarEndHour} calendarTimeFormat={calendarTimeFormat} hourSpacing={calendarHourSpacing} homeTz={homeTz} toHomeTzTime={toHomeTzTime} editingEvent={editingEvent} liveForm={liveForm} setEditingEvent={setEditingEvent} setViewMode={setViewMode} setViewDate={setViewDate} allEventsForDate={allEventsForDate} persist={persist}/>}
      {viewMode==='day'&&<TimeGrid days={[{dateKey:dkey(viewDate.getFullYear(),viewDate.getMonth(),viewDate.getDate()),label:viewDate.toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'}),isToday:viewDate.toDateString()===today.toDateString()}]} fullHeight={fullHeight} calendarStartHour={calendarStartHour} calendarEndHour={calendarEndHour} calendarTimeFormat={calendarTimeFormat} hourSpacing={calendarHourSpacing} homeTz={homeTz} toHomeTzTime={toHomeTzTime} editingEvent={editingEvent} liveForm={liveForm} setEditingEvent={setEditingEvent} setViewMode={setViewMode} setViewDate={setViewDate} allEventsForDate={allEventsForDate} persist={persist}/>}
      {editingEvent&&<EventModal event={editingEvent.event} anchor={editingEvent.anchor} onSave={handleSave} onDelete={handleDelete} onClose={()=>{setEditingEvent(null);setLiveForm(null)}} onLiveChange={setLiveForm} defaultEventDuration={defaultEventDuration} defaultReminderMinutes={defaultReminderMinutes}/>}
      {undoToast && (
        <div style={{position:'fixed',left:'50%',bottom:24,transform:'translateX(-50%)',zIndex:1001}}>
          <Toast message={`"${undoToast.title}" deleted`} actionLabel="Undo" onAction={undoDelete} />
        </div>
      )}
      {reminderToast && !undoToast && (
        <div style={{position:'fixed',left:'50%',bottom:24,transform:'translateX(-50%)',zIndex:1001}}>
          <Toast message={`Reminder: "${reminderToast.title}"`} />
        </div>
      )}
        </div>
      </div>
    </div>
  )
}
