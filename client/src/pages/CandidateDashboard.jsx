import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import AccessControl from '../components/AccessControl';
import ApplyHereButton from '../components/ApplyHereButton';
import apiClient from '../utils/api';
import { applyLinkFor, fetchOwnApplications } from '../utils/activeCycle';
import { formatDeadline, getCycleDeadline } from '../utils/getNextDeadline';
import '../styles/CandidateDashboard.css';

export default function CandidateDashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [deadline, setDeadline] = useState(null);
  const [deadlineLoading, setDeadlineLoading] = useState(true);
  const [applyOffer, setApplyOffer] = useState(null);

  const handleViewEvents = () => {
    navigate('/events');
  };

  const handleApplicationStatus = () => {
    navigate('/applications');
  };

  const handleInterviewPrep = () => {
    navigate('/interview-prep');
  };

  const handleJoinMailingList = () => {
    window.open('https://docs.google.com/forms/d/e/1FAIpQLSd-4BTc5wLDJte1YLc0jHi17FSrAAodb2AzKdEVhgAFxFEMpA/viewform', '_blank');
  };

  const handleVisitWebsite = () => {
    window.open('https://www.uconsulting.club', '_blank');
  };

  useEffect(() => {
    let cancelled = false;

    // Applications are read only to hide "Apply Here" from someone who already
    // applied, so only when there is a form to show. If they cannot be read,
    // the button stays hidden: showing it could invite a second application.
    // The exception is an unconfirmed email, which every new account starts
    // with. Hiding the form from them would cost first-time applicants, so it
    // shows with a line telling anyone who already applied not to do it again.
    const offerApplication = async (cycle) => {
      if (!applyLinkFor(cycle, [])) return;
      try {
        const applications = await fetchOwnApplications(apiClient);
        if (!cancelled) {
          setApplyOffer({ href: applyLinkFor(cycle, applications), closesAt: cycle.applicationDeadline });
        }
      } catch (error) {
        if (error?.code === 'EMAIL_NOT_CONFIRMED') {
          if (!cancelled) {
            setApplyOffer({ href: applyLinkFor(cycle, []), closesAt: cycle.applicationDeadline, unconfirmed: true });
          }
          return;
        }
        console.error('Error checking for an existing application:', error);
      }
    };

    const fetchDeadline = async () => {
      try {
        setDeadlineLoading(true);
        // The cycle open to candidates, not this candidate's own applications.
        // Deriving it from their applications showed the deadline of a cycle
        // they had already applied to and ignored the one actually open.
        const data = await apiClient.get('/active-cycle');
        if (!cancelled) {
          setDeadline(getCycleDeadline(data?.cycle));
        }
        // Not awaited, so the deadline does not wait on it.
        offerApplication(data?.cycle);
      } catch (error) {
        console.error('Error fetching next deadline:', error);
        if (!cancelled) {
          setDeadline(null);
        }
      } finally {
        if (!cancelled) {
          setDeadlineLoading(false);
        }
      }
    };

    fetchDeadline();

    return () => {
      cancelled = true;
    };
  }, []);

  const renderDeadlineValue = () => {
    if (deadlineLoading) {
      return 'Loading deadline…';
    }

    if (!deadline) {
      return 'No upcoming deadline posted';
    }

    const formatted = formatDeadline(deadline.date, deadline.hasTime);
    return `${formatted} (${deadline.cycleName || 'Unknown Cycle'})`;
  };

  return (
    <AccessControl allowedRoles={['USER']}>
      <div className="candidate-dashboard-container">
        <div className="dashboard-header">
          <h1 className="dashboard-title">Welcome, {user?.fullName}!</h1>
          <p className="dashboard-subtitle">
            Welcome to the UConsulting Application Tracking System. Here you can view events,
            track your application status, and prepare for interviews.
          </p>
        </div>

        <div className="next-deadline-banner" role="status" aria-live="polite" aria-atomic="true">
          <span className="next-deadline-label">Application deadline</span>
          <span className="next-deadline-value">{renderDeadlineValue()}</span>
          {applyOffer?.href && (
            <span className="next-deadline-action">
              <ApplyHereButton href={applyOffer.href} closesAt={applyOffer.closesAt} />
              {applyOffer.unconfirmed && (
                <span className="apply-here-caption apply-here-unconfirmed" role="note">
                  Already applied? Don&apos;t apply again. Confirm your email to see your application.
                </span>
              )}
            </span>
          )}
        </div>

        <div className="dashboard-content">
          <div className="quick-actions">
            <h2>Quick Actions</h2>
            <div className="action-cards">
              <div className="action-card" onClick={handleViewEvents}>
                <h3>View Events</h3>
                <p>Check out upcoming UConsulting events and RSVP to attend.</p>
              </div>
              <div className="action-card" onClick={handleApplicationStatus}>
                <h3>Application Status</h3>
                <p>Track the status of your application and view feedback.</p>
              </div>
              <div className="action-card" onClick={handleInterviewPrep}>
                <h3>Recruitment Resources</h3>
                <p>Access resources to help you prepare for interviews.</p>
              </div>
              <div className="action-card" onClick={handleJoinMailingList}>
                <h3>Join Our Mailing List</h3>
                <p>Stay updated on recruitment opportunities and exclusive UConsulting events.</p>
              </div>
              <div className="action-card" onClick={handleVisitWebsite}>
                <h3>Visit Our Website</h3>
                <p>Learn more about UConsulting and explore our organization.</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </AccessControl>
  );
}
