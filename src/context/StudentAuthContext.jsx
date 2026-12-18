import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  fetchStudentMe,
  loginStudentAccount,
  logoutStudentAccount,
  updateStudentAccountProfile,
} from '../api/studentPortal';

const StudentAuthContext = createContext();

export const useStudentAuth = () => useContext(StudentAuthContext);

export const StudentAuthProvider = ({ children }) => {
  const [student, setStudent] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    fetchStudentMe()
      .then((acc) => {
        if (!cancelled) setStudent(acc);
      })
      .catch(() => {
        if (!cancelled) setStudent(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loginStudent = async (loginId, password) => {
    const acc = await loginStudentAccount(loginId, password);
    setStudent(acc);
    return acc;
  };

  const logoutStudent = async () => {
    try {
      await logoutStudentAccount();
    } finally {
      setStudent(null);
    }
  };

  const updateProfile = async (changes) => {
    const updated = await updateStudentAccountProfile(changes);
    setStudent(updated);
    return updated;
  };

  const refreshStudent = async () => {
    try {
      const acc = await fetchStudentMe();
      setStudent(acc);
      return acc;
    } catch {
      setStudent(null);
      return null;
    }
  };

  return (
    <StudentAuthContext.Provider
      value={{
        student,
        loading,
        loginStudent,
        logoutStudent,
        updateProfile,
        refreshStudent,
      }}
    >
      {children}
    </StudentAuthContext.Provider>
  );
};
