import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useNavigate } from 'react-router-dom';
import { getSchoolDashboardStats } from '../services/schoolDashboard.api';
import { getSchoolSettings, type SchoolSettings } from '../services/schoolSettings.api';
import {
  getAdminTeacherAttendance,
  type AdminTeacherAttendanceResponse
} from '../services/teacherAttendanceAdmin.api';
import { formatDateForInput } from '../utils/date';
import { formatAmount, getCurrencyFormatter } from '../utils/price';

interface RecentPayment {
  _id: string;
  receiptNumber: string;
  studentName: string;
  className: string;
  amount: number;
  paymentDate: string;
  paymentMethod: string;
  status: string;
}

interface RecentStudent {
  _id: string;
  studentId: string;
  fullName: string;
  className: string;
  status: string;
  createdAt: string;
}

interface SchoolDashboardStats {
  totalStudents: number;
  maleStudents: number;
  femaleStudents: number;
  studentsPresentToday: number;
  studentsAbsentToday: number;
  teachersPresentToday: number | null;
  studentsPaidToday: number;
  studentsPaidThisMonth: number;
  studentsPaidThisYear: number;
  todaysIncome: number;
  monthlyIncome: number;
  outstandingTuition: number;
  dueSoonPayments: number;
  gracePeriodPayments: number;
  overduePayments: number;
  totalCertificates: number;
  totalTransport: number;
}

const defaultStats: SchoolDashboardStats = {
  totalStudents: 0,
  maleStudents: 0,
  femaleStudents: 0,
  studentsPresentToday: 0,
  studentsAbsentToday: 0,
  teachersPresentToday: 0,
  studentsPaidToday: 0,
  studentsPaidThisMonth: 0,
  studentsPaidThisYear: 0,
  todaysIncome: 0,
  monthlyIncome: 0,
  outstandingTuition: 0,
  dueSoonPayments: 0,
  gracePeriodPayments: 0,
  overduePayments: 0,
  totalCertificates: 0,
  totalTransport: 0
};

const defaultSchoolSettings: Pick<SchoolSettings, 'schoolName' | 'logo' | 'defaultCurrency' | 'exchangeRateUsdToKhr'> = {
  schoolName: 'School Dashboard',
  logo: '',
  defaultCurrency: 'USD',
  exchangeRateUsdToKhr: 0
};

const SchoolDashboardPage = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [stats, setStats] = useState<SchoolDashboardStats>(defaultStats);
  const [schoolSettings, setSchoolSettings] = useState(defaultSchoolSettings);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [teacherAttendance, setTeacherAttendance] = useState<AdminTeacherAttendanceResponse | null>(null);
  const [teacherAttendanceLoading, setTeacherAttendanceLoading] = useState(true);
  const [teacherAttendanceError, setTeacherAttendanceError] = useState('');

  const currencyFormatter = useMemo(
    () => getCurrencyFormatter(schoolSettings.defaultCurrency || 'USD', schoolSettings.defaultCurrency === 'KHR' ? 0 : 2),
    [schoolSettings.defaultCurrency]
  );

  const formatSummaryCurrency = (amount: number) => {
    const value = Number(amount || 0);

    if (schoolSettings.defaultCurrency === 'KHR' && schoolSettings.exchangeRateUsdToKhr > 0) {
      return formatAmount(value * schoolSettings.exchangeRateUsdToKhr, 'KHR', 0);
    }

    return currencyFormatter.format(value);
  };

  useEffect(() => {
    if (!user) {
      navigate('/login');
      return;
    }

    if (user.role !== 'admin') {
      return;
    }

    void Promise.all([loadSettings(), loadStats(), loadTeacherAttendance()]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const loadSettings = async () => {
    try {
      const response = await getSchoolSettings();
      const data = response.data || defaultSchoolSettings;
      setSchoolSettings({
        schoolName: data.schoolName || defaultSchoolSettings.schoolName,
        logo: data.logo || '',
        defaultCurrency: data.defaultCurrency || 'USD',
        exchangeRateUsdToKhr: Number(data.exchangeRateUsdToKhr || 0)
      });
    } catch (error) {
      console.error(error);
    }
  };

  const loadStats = async () => {
    setLoading(true);
    try {
      const response = await getSchoolDashboardStats();
      setStats(response.data || defaultStats);
      setMessage('');
    } catch (error) {
      console.error(error);
      setMessage('Unable to load school dashboard statistics.');
    } finally {
      setLoading(false);
    }
  };

  const loadTeacherAttendance = async () => {
    setTeacherAttendanceLoading(true);
    setTeacherAttendanceError('');
    try {
      const response = await getAdminTeacherAttendance({
        date: formatDateForInput(new Date()),
        status: 'ABSENT',
        perPage: 100
      });
      setTeacherAttendance(response.data || null);
    } catch (error) {
      console.error(error);
      setTeacherAttendanceError('Unable to load today\'s absent teacher attendance.');
    } finally {
      setTeacherAttendanceLoading(false);
    }
  };

  const absentTeachers = (teacherAttendance?.items || []).filter((item) => item.status === 'ABSENT');

  return (
    <div className="space-y-6">
      <header className="rounded-[2rem] bg-white p-8 shadow-xl ring-1 ring-border">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-4">
            <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-2xl bg-background ring-1 ring-border">
              {schoolSettings.logo ? (
                <img src={schoolSettings.logo} alt="School logo" className="h-full w-full object-cover" />
              ) : (
                <img src="/ABc.png" alt="School logo" className="h-full w-full object-cover" />
              )}
            </div>
            <div>
              <h1 className="text-3xl font-semibold text-text-primary">{schoolSettings.schoolName}</h1>
              <p className="mt-2 text-sm text-muted">Overview of students, teachers, finance, attendance, and recent activities.</p>
            </div>
          </div>
          <div className="rounded-2xl bg-background px-4 py-3 text-sm text-text-secondary ring-1 ring-border">
            <div>Currency: {schoolSettings.defaultCurrency}</div>
            <div>Exchange rate: {schoolSettings.exchangeRateUsdToKhr || 0}</div>
          </div>
        </div>
      </header>

      {message && (
        <div className="rounded-lg bg-red-50 p-4 text-sm text-red-700 ring-1 ring-red-100">{message}</div>
      )}

      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Total Students</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">{stats.totalStudents}</p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Male Students</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">{stats.maleStudents}</p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Female Students</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">{stats.femaleStudents}</p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Students Present Today</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">{stats.studentsPresentToday}</p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Students Absent Today</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">{stats.studentsAbsentToday}</p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Teachers Present Today</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">
            {stats.teachersPresentToday === null ? 'Not Available' : stats.teachersPresentToday}
          </p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Teachers Absent Today</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">
            {teacherAttendanceLoading
              ? 'Loading...'
              : teacherAttendanceError
                ? 'Unavailable'
                : teacherAttendance?.summary.byStatus.ABSENT ?? 0}
          </p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Today's Income</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">{formatSummaryCurrency(stats.todaysIncome)}</p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Students Paid Today</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">{stats.studentsPaidToday}</p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Students Paid This Month</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">{stats.studentsPaidThisMonth}</p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Students Paid This Year</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">{stats.studentsPaidThisYear}</p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Monthly Income</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">{formatSummaryCurrency(stats.monthlyIncome)}</p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Outstanding Tuition</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">{formatSummaryCurrency(stats.outstandingTuition)}</p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Due Soon Payments</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">{stats.dueSoonPayments}</p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Grace Period Payments</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">{stats.gracePeriodPayments}</p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Overdue Students</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">{stats.overduePayments}</p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Issued Certificates</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">{stats.totalCertificates}</p>
        </article>
        <article className="rounded-3xl bg-white p-6 shadow ring-1 ring-border">
          <p className="text-sm text-muted">Active Transport</p>
          <p className="mt-2 text-3xl font-semibold text-text-primary">{stats.totalTransport}</p>
        </article>
      </section>

      <section className="rounded-[2rem] bg-white p-6 shadow ring-1 ring-border">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-xl font-semibold text-text-primary">Absent Teachers Today</h2>
            <p className="mt-1 text-sm text-muted">
              Recorded ABSENT entries only. This list may differ from the summary count if teachers have no record yet or exceed the page size.
            </p>
          </div>
        </div>

        {teacherAttendanceLoading ? (
          <p className="mt-5 text-sm text-text-secondary">Loading absent teachers...</p>
        ) : teacherAttendanceError ? (
          <p role="status" className="mt-5 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
            {teacherAttendanceError}
          </p>
        ) : absentTeachers.length === 0 ? (
          <p className="mt-5 text-sm text-text-secondary">No absent teachers recorded today.</p>
        ) : (
          <ul className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {absentTeachers.map((item) => {
              const teacherName = typeof item.teacherId === 'string'
                ? item.teacherId
                : item.teacherId?.fullName || item.teacherId?.teacherId || 'Unknown teacher';
              const sessionLabel = item.sessionType
                ? item.sessionType.charAt(0).toUpperCase() + item.sessionType.slice(1)
                : 'Legacy';

              return (
                <li key={item._id} className="min-w-0 rounded-2xl border border-muted bg-background p-4">
                  <p className="break-words font-semibold text-text-primary">{teacherName}</p>
                  <p className="mt-1 text-sm text-text-secondary">{sessionLabel}</p>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
};

export default SchoolDashboardPage;
