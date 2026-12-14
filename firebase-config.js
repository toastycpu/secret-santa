// Import the functions you need from the SDKs you need
import { initializeApp } from "firebase/app";
import { getAnalytics } from "firebase/analytics";
// TODO: Add SDKs for Firebase products that you want to use
// https://firebase.google.com/docs/web/setup#available-libraries

// Your web app's Firebase configuration
// For Firebase JS SDK v7.20.0 and later, measurementId is optional
const firebaseConfig = {
  apiKey: "AIzaSyD81RDcVi3h24oqNT4Ij7goir4o4hpAGKg",
  authDomain: "secret-santa-931ee.firebaseapp.com",
  databaseURL: "https://secret-santa-931ee-default-rtdb.firebaseio.com",
  projectId: "secret-santa-931ee",
  storageBucket: "secret-santa-931ee.firebasestorage.app",
  messagingSenderId: "165839300471",
  appId: "1:165839300471:web:9ee90ebc3ae6d7154c6372",
  measurementId: "G-ZBJMPXBTD9"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);
const analytics = getAnalytics(app);
