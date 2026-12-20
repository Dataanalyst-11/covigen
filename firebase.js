// Replace these values with the Web App configuration from Firebase Console.
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

export const firebaseConfig = {
  apiKey: "AIzaSyDBPlkCQNzqFxxalQaj9Z13AV9uhX9_ZxA",
  authDomain: "covigen-production-manager.firebaseapp.com",
  projectId: "covigen-production-manager",
  storageBucket: "covigen-production-manager.firebasestorage.app",
  messagingSenderId: "249834796500",
  appId: "1:249834796500:web:33f1380dc0fd7f612d1241",
  measurementId: "G-HQC9Q23FCZ"
};

export const firebaseConfigured = !Object.values(firebaseConfig).some(v => String(v).startsWith("YOUR_"));
const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
