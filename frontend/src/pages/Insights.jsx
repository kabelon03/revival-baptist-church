import { useEffect, useState } from "react";
import axios from "axios";
import { Phone, MessageCircle, X, ChevronRight } from "lucide-react";
import {
  BarChart, Bar, LineChart, Line, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, LabelList, ResponsiveContainer,
} from "recharts";
import { API, useAuth } from "@/App";

const COLORS = {
  regular: "#2a78d6",
  occasional: "#eda100",
  drifting: "#e34948",
  visitor: "#8b5cf6",
  lapsed: "#94a3b8",
  inactive: "#e2e8f0",
};

const fmt = (d) =>
  d
    ? new Date(`${d}T00:00:00`).toLocaleDateString("en-ZA", { day: "numeric", month: "short" })
    : "—";

const fmtFull = (d) =>
  d
    ? new Date(`${d}T00:00:00`).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" })
    : "—";

const rateColor = (r) => (r >= 80 ? COLORS.regular : r >= 65 ? COLORS.occasional : COLORS.drifting);

// 0692637739 -> https://wa.me/27692637739
const waLink = (phone) => {
  const digits = (phone || "").replace(/\D/g, "");
  if (!digits) return null;
  return `https://wa.me/${digits.startsWith("0") ? `27${digits.slice(1)}` : digits}`;
};

const StatCard = ({ label, value, sub, danger }) => (
  <div className="bg-white border border-slate-200 rounded-lg p-3">
    <p className="text-xs text-slate-500">{label}</p>
    <p className={`text-2xl font-semibold ${danger ? "text-red-500" : "text-slate-900"}`}>{value}</p>
    <p className="text-xs text-slate-500">{sub}</p>
  </div>
);

// <WeeklyChart>
const CHART_TYPES = [
  ["bar", "Bar"],
  ["line", "Line"],
  ["pie", "Pie"],
];
const PIE_COLORS = ["#2a78d6", "#eda100", "#e34948", "#8b5cf6", "#0ea5a4", "#f97316", "#64748b", "#22c55e"];
const CHART_STORAGE_KEY = "insightsChartType";

const readChartType = () => {
  try {
    const v = window.localStorage.getItem(CHART_STORAGE_KEY);
    return CHART_TYPES.some(([k]) => k === v) ? v : "bar";
  } catch {
    return "bar";
  }
};

const WeeklyChart = ({ weekly, initialType }) => {
  const [type, setType] = useState(() => initialType || readChartType());
  const rows = weekly.map((w) => ({ name: fmt(w.date), value: w.present }));

  const choose = (key) => {
    setType(key);
    try {
      window.localStorage.setItem(CHART_STORAGE_KEY, key);
    } catch {
      /* ignore: choice just won't be remembered */
    }
  };

  const axisTick = { fontSize: 11, fill: "#64748b" };
  const margin = { top: 16, right: 8, left: 0, bottom: 0 };

  let chart;
  if (type === "line") {
    chart = (
      <LineChart data={rows} margin={margin}>
        <CartesianGrid stroke="#e2e8f0" vertical={false} />
        <XAxis dataKey="name" tick={axisTick} />
        <YAxis width={36} tick={axisTick} domain={["auto", "auto"]} />
        <Tooltip />
        <Line type="monotone" dataKey="value" name="Present" stroke="#2a78d6" strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false}>
          <LabelList dataKey="value" position="top" fontSize={11} fill="#475569" />
        </Line>
      </LineChart>
    );
  } else if (type === "pie") {
    chart = (
      <PieChart>
        <Pie data={rows} dataKey="value" nameKey="name" outerRadius="75%" label={({ value }) => value} isAnimationActive={false}>
          {rows.map((r, i) => (
            <Cell key={r.name} fill={PIE_COLORS[i % PIE_COLORS.length]} />
          ))}
        </Pie>
        <Tooltip />
        <Legend iconSize={8} wrapperStyle={{ fontSize: 11 }} />
      </PieChart>
    );
  } else {
    chart = (
      <BarChart data={rows} margin={margin}>
        <CartesianGrid stroke="#e2e8f0" vertical={false} />
        <XAxis dataKey="name" tick={axisTick} />
        <YAxis width={36} tick={axisTick} />
        <Tooltip />
        <Bar dataKey="value" name="Present" fill="#2a78d6" radius={[4, 4, 0, 0]} isAnimationActive={false}>
          <LabelList dataKey="value" position="top" fontSize={11} fill="#475569" />
        </Bar>
      </BarChart>
    );
  }

  return (
    <div data-testid="weekly-chart">
      <div className="flex items-center justify-between mb-3">
        <p className="text-sm font-medium text-slate-900">Weekly attendance</p>
        <div className="flex gap-1">
          {CHART_TYPES.map(([key, label]) => (
            <button
              key={key}
              onClick={() => choose(key)}
              className={`px-2.5 py-1 rounded-full text-xs border transition-colors ${
                type === key
                  ? "bg-blue-500 border-blue-500 text-white"
                  : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
              }`}
              data-testid={`chart-type-${key}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="h-48 w-full">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 320, height: 192 }}>
          {chart}
        </ResponsiveContainer>
      </div>
      {type === "pie" && (
        <p className="text-xs text-slate-500 mt-1">Each slice is one service's share of the total attendance.</p>
      )}
    </div>
  );
};
// </WeeklyChart>

const Insights = () => {
  const { credentials } = useAuth();
  const [zone, setZone] = useState(null);
  const [endDate, setEndDate] = useState("");   // "" = the latest services
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [profile, setProfile] = useState(null);
  const [profileLoading, setProfileLoading] = useState(false);

  const authConfig = () => ({
    auth: { username: credentials?.username, password: credentials?.password },
  });

  useEffect(() => {
    if (!credentials) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    axios
      .get(`${API}/dashboard/summary`, {
        auth: { username: credentials.username, password: credentials.password },
        params: { ...(zone ? { zone } : {}), ...(endDate ? { end: endDate } : {}) },
      })
      .then((r) => !cancelled && setData(r.data))
      .catch(() => !cancelled && setError("Could not load insights. Please try again."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [zone, endDate, credentials]);

  const openProfile = async (id) => {
    setProfile(null);
    setProfileLoading(true);
    try {
      const r = await axios.get(`${API}/dashboard/members/${id}`, {
        ...authConfig(),
        params: endDate ? { end: endDate } : {},
      });
      setProfile(r.data);
    } catch {
      setProfileLoading(false);
      setError("Could not load that member.");
      return;
    }
    setProfileLoading(false);
  };

  const closeProfile = () => {
    setProfile(null);
    setProfileLoading(false);
  };

  const cards = data?.cards;
  const splitTotal = data?.split
    ? Object.values(data.split).reduce((a, b) => a + b, 0)
    : 0;

  return (
    <div className="max-w-5xl mx-auto px-4 py-6 space-y-4" data-testid="insights-page">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Attendance Insights</h1>
          <p className="text-sm text-slate-500">
            {data?.dates?.length
              ? `${endDate ? "" : "Last "}${data.dates.length} services · ${fmtFull(data.dates[0])} to ${fmtFull(data.dates[data.dates.length - 1])}`
              : "Based on recorded attendance"}
          </p>
        </div>
        {data?.available?.length > 1 && (
          <label className="text-xs text-slate-500">
            Period ending
            <select
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="block mt-1 border border-slate-200 rounded-md bg-white text-sm text-slate-900 px-2 py-1.5"
              data-testid="period-select"
            >
              <option value="">Latest ({fmtFull(data.available[0])})</option>
              {data.available.slice(1).map((d) => (
                <option key={d} value={d}>
                  {fmtFull(d)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 text-red-600 text-sm" data-testid="insights-error">
          {error}
        </div>
      )}

      {/* Zone filter */}
      {data?.zones?.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-1" data-testid="zone-chips">
          {[null, ...data.zones.map((z) => z.zone)].map((z) => {
            const on = z === zone;
            return (
              <button
                key={z || "all"}
                onClick={() => setZone(z)}
                className={`shrink-0 px-3 py-1.5 rounded-full text-sm border transition-colors ${
                  on
                    ? "bg-blue-500 border-blue-500 text-white"
                    : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
                }`}
              >
                {z || "All zones"}
              </button>
            );
          })}
        </div>
      )}

      {loading && !data && (
        <div className="flex justify-center py-16">
          <div className="spinner w-8 h-8" />
        </div>
      )}

      {data && !cards && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 text-slate-500 text-sm">
          No attendance has been recorded yet.
        </div>
      )}

      {cards && (
        <div className={loading ? "opacity-60 transition-opacity space-y-4" : "space-y-4"}>
          {/* Headline numbers */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <StatCard
              label={endDate ? fmtFull(endDate) : "Last service"}
              value={cards.last_sunday}
              sub={`${zone || "All zones"}${cards.excused_last_sunday ? ` · ${cards.excused_last_sunday} excused` : ""}`}
            />
            <StatCard label="Avg attendance" value={cards.avg_attendance} sub="per service" />
            <StatCard label="Regulars" value={cards.regulars} sub={`of ${cards.members} people`} />
            <StatCard label="Need follow-up" value={cards.need_followup} sub="Missed latest 3" danger />
          </div>

          {/* Weekly chart */}
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <WeeklyChart weekly={data.weekly} />
          </div>

          {/* Zone comparison */}
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-sm font-medium text-slate-900">Attendance by zone</p>
            <p className="text-xs text-slate-500 mb-3">
              Average turnout among people who came in the last 8 services. Tap a zone to filter.
            </p>
            <div className="space-y-1">
              {data.zones.map((z) => {
                const dim = zone && zone !== z.zone;
                return (
                  <button
                    key={z.zone}
                    onClick={() => setZone(zone === z.zone ? null : z.zone)}
                    className={`w-full text-left py-2 transition-opacity ${dim ? "opacity-40" : ""}`}
                  >
                    <div className="flex justify-between text-sm mb-1">
                      <span className="text-slate-900">{z.zone}</span>
                      <span className="text-slate-500 text-xs sm:text-sm">
                        {z.rate}% · {z.drifting} drifting · {z.lapsed} lapsed · {z.inactive} never came
                      </span>
                    </div>
                    <div className="h-2 rounded bg-slate-200">
                      <div
                        className="h-2 rounded"
                        style={{ width: `${z.rate}%`, background: rateColor(z.rate) }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Who's showing up */}
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-sm font-medium text-slate-900 mb-3">
              Who's showing up{zone ? ` · ${zone}` : ""}
            </p>
            {splitTotal > 0 && (
              <div className="flex h-3.5 gap-0.5 rounded overflow-hidden mb-3">
                {Object.keys(COLORS).map((k) => (
                  <div key={k} style={{ flex: data.split[k], background: COLORS[k] }} />
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
              {[
                ["regular", "Regular"],
                ["occasional", "Occasional"],
                ["drifting", "Drifting"],
                ["visitor", "Visitors"],
                ["lapsed", "Lapsed"],
                ["inactive", "Never came"],
              ].map(([k, label]) => (
                <span key={k} className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm" style={{ background: COLORS[k] }} />
                  {label} {data.split[k]}
                </span>
              ))}
            </div>
          </div>

          {/* Follow-up list */}
          <div className="bg-white border border-slate-200 rounded-lg px-4 pt-3 pb-1">
            <p className="text-sm font-medium text-slate-900 mb-1">
              Haven't been in a while{zone ? ` · ${zone}` : ""}
            </p>
            {data.followup.length === 0 && (
              <p className="text-sm text-slate-500 py-3">Nobody needs follow-up right now.</p>
            )}
            {data.followup.map((p) => (
              <button
                key={p.id}
                onClick={() => openProfile(p.id)}
                className="w-full flex items-center justify-between py-3 border-t border-slate-100 text-left hover:bg-slate-50"
                data-testid="followup-row"
              >
                <div>
                  <p className="text-sm text-slate-900">
                    {p.name}
                    {p.status === "First Time Visitor" && (
                      <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-700">
                        Visitor
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-slate-500">
                    {p.zone} · came {p.came} of last {data.dates.length} · last seen {fmt(p.last_attended)}
                  </p>
                </div>
                <div className="flex items-center gap-1 text-xs text-red-500">
                  {p.weeks_missed} wks
                  <ChevronRight className="w-4 h-4 text-slate-400" />
                </div>
              </button>
            ))}
          </div>

          {/* Recent visitors */}
          <div className="bg-white border border-slate-200 rounded-lg px-4 pt-3 pb-1">
            <p className="text-sm font-medium text-slate-900">
              Recent visitors{zone ? ` · ${zone}` : ""}
            </p>
            <p className="text-xs text-slate-500 mb-1">
              First-time visitors from the last {data.dates.length} services. A welcome call goes a long way.
            </p>
            {(data.visitors || []).length === 0 && (
              <p className="text-sm text-slate-500 py-3">No recent visitors.</p>
            )}
            {(data.visitors || []).map((v) => (
              <button
                key={v.id}
                onClick={() => openProfile(v.id)}
                className="w-full flex items-center justify-between py-3 border-t border-slate-100 text-left hover:bg-slate-50"
                data-testid="visitor-row"
              >
                <div>
                  <p className="text-sm text-slate-900">
                    {v.name}
                    {v.came >= 2 && (
                      <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-green-100 text-green-700">
                        Returned
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-slate-500">
                    {v.zone} · came {v.came} {v.came === 1 ? "time" : "times"} · last seen {fmt(v.last_attended)}
                  </p>
                </div>
                <div className="flex items-center gap-1 text-xs text-slate-500">
                  {v.weeks_missed === 0 ? "Came last service" : `${v.weeks_missed} wks ago`}
                  <ChevronRight className="w-4 h-4 text-slate-400" />
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Member profile panel */}
      {(profile || profileLoading) && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40" onClick={closeProfile}>
          <div
            className="w-full max-w-md h-full bg-slate-50 p-5 overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
            data-testid="member-profile"
          >
            <button
              onClick={closeProfile}
              className="flex items-center gap-1 text-sm text-slate-500 mb-4"
            >
              <X className="w-4 h-4" /> Close
            </button>

            {profileLoading && (
              <div className="flex justify-center py-16">
                <div className="spinner w-8 h-8" />
              </div>
            )}

            {profile && (
              <div className="space-y-4">
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <p className="text-lg font-semibold text-slate-900">{profile.name}</p>
                  <p className="text-sm text-slate-500 mb-3">
                    {profile.zone}
                    {profile.group ? ` · ${profile.group}` : ""}
                    {profile.status ? ` · ${profile.status}` : ""}
                  </p>
                  {profile.call_link ? (
                    <div className="flex gap-2">
                      <a
                        href={profile.call_link}
                        className="flex-1 inline-flex items-center justify-center gap-2 rounded-md bg-blue-500 hover:bg-blue-600 text-white py-2.5 text-sm"
                      >
                        <Phone className="w-4 h-4" /> Call
                      </a>
                      <a
                        href={waLink(profile.phone)}
                        target="_blank"
                        rel="noreferrer"
                        className="flex-1 inline-flex items-center justify-center gap-2 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 py-2.5 text-sm"
                      >
                        <MessageCircle className="w-4 h-4" /> WhatsApp
                      </a>
                    </div>
                  ) : (
                    <p className="text-sm text-slate-500">No phone number on file.</p>
                  )}
                  {profile.phone && <p className="text-xs text-slate-500 mt-2">{profile.phone}</p>}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <StatCard label="Last attended" value={fmt(profile.last_attended)} sub="most recent service" />
                  <StatCard label="Attendance rate" value={`${profile.rate}%`} sub={`last ${profile.history.length} services`} />
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <p className="text-sm font-medium text-slate-900 mb-2">Recent services</p>
                  <div className="grid grid-cols-8 gap-1">
                    {profile.history.map((h) => (
                      <div
                        key={h.date}
                        title={`${fmt(h.date)}: ${h.present ? "there" : h.excused ? "excused" : "not there"}`}
                        className="h-7 rounded"
                        style={{ background: h.present ? COLORS.regular : h.excused ? COLORS.occasional : "#e2e8f0" }}
                      />
                    ))}
                  </div>
                  <div className="flex justify-between text-[11px] text-slate-500 mt-1">
                    <span>{fmt(profile.history[0]?.date)}</span>
                    <span>{fmt(profile.history[profile.history.length - 1]?.date)}</span>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-2">
                    Blue: there · Amber: excused · Grey: not there
                  </p>
                  {profile.history.filter((h) => h.excused).map((h) => (
                    <p key={h.date} className="text-xs text-amber-700 mt-1">
                      {fmt(h.date)} · Excused{h.reason ? `: ${h.reason}` : ""}
                    </p>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default Insights;
